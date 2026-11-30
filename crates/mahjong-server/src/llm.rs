//! Narrow asynchronous `LlmClient` abstraction and OpenAI-compatible HTTP client
//! for the mandatory LAN Windows `llama-server` inference dependency.

use std::future::Future;
use std::pin::Pin;
use std::sync::RwLock;
use std::time::Duration;

use hyper::{Method, StatusCode};
use mahjong_core::Seat;
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::lan_http::{
    format_http_error_snippet, resolve_lan_base_url, LanHttpError, ParsedEndpoint,
};
use crate::persona::{PersonaId, PersonaMood};
use crate::persona_memory::normalize_grudge_note;
use crate::storage::normalize_single_line_text;

/// Environment variable enabling single-line runtime LLM banter debug logging (`1`/`true`/`yes`/`on`).
pub const LLM_DEBUG_ENV_VAR: &str = "MAJJJ_LLM_DEBUG";

/// Maximum Unicode scalar characters emitted for `reasoning_content` in a single-line debug log.
const MAX_DEBUG_REASONING_CHARS: usize = 240;

/// Default LAN Windows `llama-server` endpoint (see Spec #63 / #65).
pub const DEFAULT_LLM_BASE_URL: &str = "http://192.168.5.50:8080";

const DEFAULT_HEALTH_TIMEOUT: Duration = Duration::from_secs(3);
/// Default HTTP request timeout for `/v1/chat/completions` with native thinking enabled (`20s`).
pub const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const DEFAULT_TEMPERATURE: f32 = 0.9;
const DEFAULT_TOP_P: f32 = 0.9;
const DEFAULT_PRESENCE_PENALTY: f32 = 0.4;
const DEFAULT_REPEAT_PENALTY: f32 = 1.1;
const DEFAULT_MAX_TOKENS: u32 = 512;
/// Safety ceiling in Unicode scalar chars for extreme runaway `speak: true` banter text.
pub const MAX_BANTER_TEXT_CHARS: usize = 20;

/// Boxed `Send` future returned by [`LlmClient`] methods.
pub type LlmFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Chat role for an ordered historical turn attached to [`BanterGenerationRequest`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BanterMessageRole {
    /// Other seats' public banter, any seat's quick emote, or a minimal scene bridge.
    User,
    /// Current speaker's own committed `speak: true` structured JSON output (`ADR-0019`).
    Assistant,
}

impl BanterMessageRole {
    /// Returns the OpenAI `/v1/chat/completions` wire role string (`"user"` or `"assistant"`).
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Assistant => "assistant",
        }
    }
}

/// One historical dialogue message attached to [`BanterGenerationRequest`].
///
/// Intentionally carries only `role` and `content` (never `reasoning_content`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BanterHistoryMessage {
    /// Chat role (`User` or `Assistant`).
    pub role: BanterMessageRole,
    /// Message content (compact public table chatter for `User`, or compact JSON for `Assistant`).
    pub content: String,
}

impl BanterHistoryMessage {
    /// Creates a historical `user` message.
    #[must_use]
    pub fn user(content: impl Into<String>) -> Self {
        Self {
            role: BanterMessageRole::User,
            content: content.into(),
        }
    }

    /// Creates a historical `assistant` message.
    #[must_use]
    pub fn assistant(content: impl Into<String>) -> Self {
        Self {
            role: BanterMessageRole::Assistant,
            content: content.into(),
        }
    }
}

/// Minimal bridge turn inserted when alternation normalization sees an opening or
/// consecutive `assistant` turn with no intervening `user` turn.
pub(crate) const MULTITURN_BRIDGE_USER_CONTENT: &str = "（牌局继续推进）";

/// Normalizes an ordered sequence of dialogue turns into strictly alternating `User` / `Assistant`
/// history: drops blank entries, coalesces consecutive `User` turns with `'\n'`, and inserts
/// [`MULTITURN_BRIDGE_USER_CONTENT`] before an opening or consecutive `Assistant` turn.
pub(crate) fn normalize_alternating_history(
    raw: impl IntoIterator<Item = BanterHistoryMessage>,
) -> Vec<BanterHistoryMessage> {
    let mut normalized: Vec<BanterHistoryMessage> = Vec::new();
    for msg in raw {
        if msg.content.trim().is_empty() {
            continue;
        }
        match msg.role {
            BanterMessageRole::User => {
                if let Some(last) = normalized.last_mut() {
                    if last.role == BanterMessageRole::User {
                        last.content.push('\n');
                        last.content.push_str(&msg.content);
                        continue;
                    }
                }
                normalized.push(msg);
            }
            BanterMessageRole::Assistant => {
                let needs_bridge = normalized
                    .last()
                    .is_none_or(|last| last.role == BanterMessageRole::Assistant);
                if needs_bridge {
                    normalized.push(BanterHistoryMessage::user(MULTITURN_BRIDGE_USER_CONTENT));
                }
                normalized.push(msg);
            }
        }
    }
    normalized
}

/// Structured request for generating one persona banter line (`牌桌台词`).
#[derive(Debug, Clone, PartialEq)]
pub struct BanterGenerationRequest {
    /// System prompt establishing persona identity, 6 mood anchors, and output rules.
    pub system_prompt: String,
    /// Ordered prior dialogue turns (`User` / `Assistant`, never containing `reasoning_content`).
    pub history: Vec<BanterHistoryMessage>,
    /// User prompt describing the current highlight event and privacy-safe table facts.
    pub user_prompt: String,
    /// Sampling temperature (`#65` default: `0.9`).
    pub temperature: f32,
    /// Nucleus sampling `top_p` (`#65` default: `0.9`).
    pub top_p: f32,
    /// Presence penalty encouraging varied phrasing (`#65` default: `0.4`).
    pub presence_penalty: f32,
    /// Repeat penalty discouraging repetitive phrasing (`#65` default: `1.1`).
    pub repeat_penalty: f32,
    /// Maximum completion tokens for a concise single-line JSON output.
    pub max_tokens: u32,
    /// Optional speaking seat metadata for runtime LLM debug logging.
    pub seat: Option<Seat>,
    /// Optional speaking persona metadata for runtime LLM debug logging.
    pub persona_id: Option<PersonaId>,
}

impl BanterGenerationRequest {
    /// Builds a banter generation request using `#65`-tuned sampling defaults.
    #[must_use]
    pub fn new(system_prompt: impl Into<String>, user_prompt: impl Into<String>) -> Self {
        Self {
            system_prompt: system_prompt.into(),
            history: Vec::new(),
            user_prompt: user_prompt.into(),
            temperature: DEFAULT_TEMPERATURE,
            top_p: DEFAULT_TOP_P,
            presence_penalty: DEFAULT_PRESENCE_PENALTY,
            repeat_penalty: DEFAULT_REPEAT_PENALTY,
            max_tokens: DEFAULT_MAX_TOKENS,
            seat: None,
            persona_id: None,
        }
    }

    /// Attaches ordered prior multi-turn dialogue history for `/v1/chat/completions`.
    #[must_use]
    pub fn with_history(mut self, history: Vec<BanterHistoryMessage>) -> Self {
        self.history = history;
        self
    }

    /// Attaches speaker seat & persona metadata for runtime debug logs (`MAJJJ_LLM_DEBUG=1`).
    #[must_use]
    pub fn with_speaker(mut self, seat: Seat, persona_id: PersonaId) -> Self {
        self.seat = Some(seat);
        self.persona_id = Some(persona_id);
        self
    }
}

fn is_truthy_env_flag(raw: &str) -> bool {
    matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "1" | "true" | "yes" | "on"
    )
}

/// Returns `true` when runtime LLM banter debug logging is enabled via `MAJJJ_LLM_DEBUG`.
#[must_use]
pub fn llm_debug_enabled() -> bool {
    std::env::var(LLM_DEBUG_ENV_VAR)
        .ok()
        .is_some_and(|raw| is_truthy_env_flag(&raw))
}

fn format_bounded_reasoning(reasoning_content: Option<&str>) -> (usize, String) {
    let Some(raw) = reasoning_content else {
        return (0, String::new());
    };
    let normalized = normalize_single_line_text(raw);
    let total_chars = normalized.chars().count();
    if total_chars <= MAX_DEBUG_REASONING_CHARS {
        return (total_chars, normalized);
    }
    let truncated: String = normalized.chars().take(MAX_DEBUG_REASONING_CHARS).collect();
    (total_chars, format!("{truncated}..."))
}

/// Formats one single-line structured debug log entry for a parsed LLM banter decision,
/// including normalized/bounded `reasoning_content` and `speak: true/false`.
#[must_use]
pub fn format_banter_debug_log(
    seat: Option<Seat>,
    persona_id: Option<PersonaId>,
    output: &BanterOutput,
    reasoning_content: Option<&str>,
) -> String {
    let seat_str = seat.map_or_else(|| "None".to_string(), |s| format!("{s:?}"));
    let persona_str = persona_id.map_or_else(|| "None".to_string(), |p| format!("{p:?}"));
    let (reasoning_chars, reasoning_excerpt) = format_bounded_reasoning(reasoning_content);
    format!(
        "[llm-debug] seat={seat_str} persona_id={persona_str} speak={} mood={:?} text={:?} reasoning_chars={reasoning_chars} reasoning_content={reasoning_excerpt:?}",
        output.speak, output.mood, output.text
    )
}

pub(crate) fn emit_banter_debug_log(
    seat: Option<Seat>,
    persona_id: Option<PersonaId>,
    output: &BanterOutput,
    reasoning_content: Option<&str>,
) {
    if llm_debug_enabled() {
        eprintln!(
            "{}",
            format_banter_debug_log(seat, persona_id, output, reasoning_content)
        );
    }
}

pub(crate) fn emit_banter_commit_debug_log(
    seat: Seat,
    persona_id: PersonaId,
    output: &BanterOutput,
    outcome: &str,
) {
    if llm_debug_enabled() {
        eprintln!(
            "[llm-debug] commit seat={seat:?} persona_id={persona_id:?} speak={} mood={:?} text={:?} outcome={outcome}",
            output.speak, output.mood, output.text
        );
    }
}

/// Validated structured output returned by the inference server (`{ speak, mood, text }`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BanterOutput {
    /// Whether the persona chooses to speak out loud (`true`) or remain silent (`false`).
    pub speak: bool,
    /// Model-selected discrete persona mood (`牌友情绪`).
    pub mood: PersonaMood,
    /// Single-line Chinese banter text (`牌桌台词`; normalized to `""` when `speak == false`).
    pub text: String,
}

impl BanterOutput {
    /// Convenience constructor for an audible spoken banter decision (`speak: true`).
    #[must_use]
    pub fn spoken(mood: PersonaMood, text: impl Into<String>) -> Self {
        Self {
            speak: true,
            mood,
            text: text.into(),
        }
    }

    /// Convenience constructor for a silent mood-only decision (`speak: false`, empty text).
    #[must_use]
    pub fn silent(mood: PersonaMood) -> Self {
        Self {
            speak: false,
            mood,
            text: String::new(),
        }
    }
}

/// Structured request for distilling one concise persona grudge note (`<= 30` chars).
#[derive(Debug, Clone, PartialEq)]
pub struct MemoryNoteRequest {
    /// System prompt establishing persona identity and strict `{ "note": "..." }` JSON output.
    pub system_prompt: String,
    /// User prompt describing the memorable hand or finished match outcome.
    pub user_prompt: String,
    /// Sampling temperature.
    pub temperature: f32,
    /// Nucleus sampling `top_p`.
    pub top_p: f32,
    /// Maximum completion tokens for a concise single-line JSON output.
    pub max_tokens: u32,
}

impl MemoryNoteRequest {
    /// Builds a memory note generation request using tuned concise-output defaults.
    #[must_use]
    pub fn new(system_prompt: impl Into<String>, user_prompt: impl Into<String>) -> Self {
        Self {
            system_prompt: system_prompt.into(),
            user_prompt: user_prompt.into(),
            temperature: 0.7,
            top_p: DEFAULT_TOP_P,
            max_tokens: 80,
        }
    }
}

/// Successful health/model probe result returned by [`LlmClient::health_check`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LlmHealthStatus {
    /// Normalized endpoint base URL.
    pub endpoint: String,
    /// Discovered active model identifier from `/v1/models`.
    pub model_id: String,
}

/// Errors produced by [`LlmClient`] probing or completion calls.
#[derive(Debug, Clone, Error, PartialEq, Eq)]
pub enum LlmError {
    /// Configured base URL is malformed or uses an unsupported scheme.
    #[error("推理服务地址无效（{endpoint}）：{reason}")]
    InvalidEndpoint { endpoint: String, reason: String },
    /// TCP connection or HTTP transport error.
    #[error("无法连接到推理服务（{endpoint}）：{reason}")]
    Transport { endpoint: String, reason: String },
    /// Request exceeded the configured timeout.
    #[error("推理服务请求超时（{endpoint}，超过 {timeout_ms}ms）")]
    Timeout { endpoint: String, timeout_ms: u64 },
    /// HTTP status code was not 2xx.
    #[error("推理服务返回异常状态码 HTTP {status}（{endpoint}）：{body}")]
    HttpStatus {
        endpoint: String,
        status: u16,
        body: String,
    },
    /// Response JSON was missing expected fields or violated schema.
    #[error("推理服务返回格式异常：{reason}")]
    InvalidResponse { reason: String },
    /// `/v1/models` returned an empty model list.
    #[error("推理服务（{endpoint}）未加载可用模型")]
    NoModelsAvailable { endpoint: String },
    /// Response leaked `<think>` / `</think>` chain-of-thought tags into `content` or `text`.
    #[error("推理响应包含被禁止的思考链内容")]
    ThinkingLeakage,
    /// Parsed banter text was empty after normalization.
    #[error("推理响应台词文本为空")]
    EmptyBanterText,
}

/// Narrow asynchronous boundary for talking to the LAN inference service.
///
/// Production code uses [`OpenAiLlmClient`]; tests inject local fake HTTP servers
/// or deterministic in-memory stubs through `ServerConfig::with_llm_client` or
/// `TableOptions::with_llm_client`.
pub trait LlmClient: Send + Sync + std::fmt::Debug {
    /// Returns the human-readable endpoint description for diagnostics and errors.
    fn endpoint(&self) -> &str;

    /// Probes `/health` and `/v1/models` to verify the inference service is ready.
    fn health_check(&self) -> LlmFuture<'_, Result<LlmHealthStatus, LlmError>>;

    /// Requests one structured `{ speak, mood, text }` banter decision from the inference service.
    fn generate_banter(
        &self,
        request: BanterGenerationRequest,
    ) -> LlmFuture<'_, Result<BanterOutput, LlmError>>;

    /// Requests one concise structured `{ note }` grudge note (`<= 30` chars) for `PersonaMemory`.
    ///
    /// Defaults to returning an empty string (ignored by storage) so existing test doubles
    /// compile without changes while production and memory tests override it.
    fn generate_memory_note(
        &self,
        _request: MemoryNoteRequest,
    ) -> LlmFuture<'_, Result<String, LlmError>> {
        Box::pin(async { Ok(String::new()) })
    }
}

impl From<LanHttpError> for LlmError {
    fn from(err: LanHttpError) -> Self {
        match err {
            LanHttpError::InvalidEndpoint { endpoint, reason } => {
                Self::InvalidEndpoint { endpoint, reason }
            }
            LanHttpError::Transport { endpoint, reason } => Self::Transport { endpoint, reason },
            LanHttpError::Timeout {
                endpoint,
                timeout_ms,
            } => Self::Timeout {
                endpoint,
                timeout_ms,
            },
        }
    }
}

/// Resolves the effective LLM base URL with strict precedence:
/// CLI `--llm-url` / `MAJJJ_LLM_URL` > persisted `preferences.json` `llm_base_url` > [`DEFAULT_LLM_BASE_URL`].
#[must_use]
pub fn resolve_llm_base_url(cli_or_env: Option<&str>, persisted_pref: Option<&str>) -> String {
    resolve_lan_base_url(cli_or_env, persisted_pref, DEFAULT_LLM_BASE_URL)
}

/// Production HTTP/1.1 OpenAI-compatible client targeting `llama-server`.
pub struct OpenAiLlmClient {
    endpoint: ParsedEndpoint,
    health_timeout: Duration,
    request_timeout: Duration,
    discovered_model: RwLock<Option<String>>,
}

impl std::fmt::Debug for OpenAiLlmClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OpenAiLlmClient")
            .field("endpoint", &self.endpoint.raw_normalized)
            .field("health_timeout", &self.health_timeout)
            .field("request_timeout", &self.request_timeout)
            .finish()
    }
}

impl OpenAiLlmClient {
    /// Creates a new client for the given `http://...` base URL with default timeouts.
    ///
    /// # Errors
    ///
    /// Returns [`LlmError::InvalidEndpoint`] if `base_url` is malformed.
    pub fn new(base_url: &str) -> Result<Self, LlmError> {
        let endpoint = ParsedEndpoint::parse(base_url)?;
        Ok(Self {
            endpoint,
            health_timeout: DEFAULT_HEALTH_TIMEOUT,
            request_timeout: DEFAULT_REQUEST_TIMEOUT,
            discovered_model: RwLock::new(None),
        })
    }

    /// Overrides the timeout used for `/health` and `/v1/models` probing.
    #[must_use]
    pub fn with_health_timeout(mut self, timeout: Duration) -> Self {
        self.health_timeout = timeout;
        self
    }

    /// Overrides the timeout used for `/v1/chat/completions` generation requests.
    #[must_use]
    pub fn with_request_timeout(mut self, timeout: Duration) -> Self {
        self.request_timeout = timeout;
        self
    }

    fn current_model(&self) -> String {
        self.discovered_model
            .read()
            .ok()
            .and_then(|guard| guard.clone())
            .unwrap_or_else(|| "local".to_string())
    }

    fn set_discovered_model(&self, model: String) {
        if let Ok(mut guard) = self.discovered_model.write() {
            *guard = Some(model);
        }
    }

    async fn send_http(
        &self,
        method: Method,
        suffix: &str,
        body: Option<Vec<u8>>,
        timeout: Duration,
    ) -> Result<(StatusCode, Vec<u8>), LlmError> {
        let (status, _headers, collected) = self
            .endpoint
            .send_http(method, suffix, body, timeout)
            .await?;
        Ok((status, collected))
    }
}

#[derive(Debug, Deserialize)]
struct HealthBody {
    status: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ModelsResponse {
    data: Vec<ModelEntry>,
}

#[derive(Debug, Deserialize)]
struct ModelEntry {
    id: String,
}

#[derive(Debug, Deserialize)]
struct ChatCompletionResponse {
    choices: Vec<ChatChoice>,
}

#[derive(Debug, Deserialize)]
struct ChatChoice {
    message: ChatMessageResponse,
}

#[derive(Debug, Deserialize)]
struct ChatMessageResponse {
    content: Option<String>,
    #[serde(default)]
    reasoning_content: Option<String>,
}

fn contains_thinking_tag(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("<think>") || lower.contains("</think>")
}

fn extract_completion_content(
    body: &[u8],
    context_label: &str,
) -> Result<(String, Option<String>), LlmError> {
    let parsed: ChatCompletionResponse =
        serde_json::from_slice(body).map_err(|err| LlmError::InvalidResponse {
            reason: format!("{context_label} JSON 解析失败：{err}"),
        })?;
    let Some(choice) = parsed.choices.into_iter().next() else {
        return Err(LlmError::InvalidResponse {
            reason: "choices 为空".to_string(),
        });
    };
    let Some(content) = choice.message.content else {
        return Err(LlmError::InvalidResponse {
            reason: "message.content 缺失".to_string(),
        });
    };
    if contains_thinking_tag(&content) {
        return Err(LlmError::ThinkingLeakage);
    }
    Ok((content, choice.message.reasoning_content))
}

fn clamp_banter_text_chars(text: String) -> String {
    if text.chars().count() <= MAX_BANTER_TEXT_CHARS {
        return text;
    }
    text.chars()
        .take(MAX_BANTER_TEXT_CHARS)
        .collect::<String>()
        .trim_end()
        .to_string()
}

fn build_alternating_chat_messages(request: &BanterGenerationRequest) -> Vec<serde_json::Value> {
    let mut normalized = normalize_alternating_history(request.history.iter().cloned());

    if let Some(last) = normalized.last_mut() {
        if last.role == BanterMessageRole::User {
            last.content.push_str("\n\n");
            last.content.push_str(&request.user_prompt);
        } else {
            normalized.push(BanterHistoryMessage::user(request.user_prompt.clone()));
        }
    } else {
        normalized.push(BanterHistoryMessage::user(request.user_prompt.clone()));
    }

    let mut messages = Vec::with_capacity(normalized.len() + 1);
    messages.push(serde_json::json!({
        "role": "system",
        "content": request.system_prompt,
    }));
    for turn in normalized {
        messages.push(serde_json::json!({
            "role": turn.role.as_str(),
            "content": turn.content,
        }));
    }
    messages
}

fn build_chat_completions_payload(
    model: &str,
    request: &BanterGenerationRequest,
) -> serde_json::Value {
    let messages = build_alternating_chat_messages(request);
    serde_json::json!({
        "model": model,
        "messages": messages,
        "temperature": request.temperature,
        "top_p": request.top_p,
        "presence_penalty": request.presence_penalty,
        "repeat_penalty": request.repeat_penalty,
        "max_tokens": request.max_tokens,
        "stream": false,
        "chat_template_kwargs": {
            "enable_thinking": true
        },
        "response_format": {
            "type": "json_schema",
            "json_schema": {
                "name": "table_banter",
                "strict": true,
                "schema": {
                    "type": "object",
                    "properties": {
                        "speak": {
                            "type": "boolean"
                        },
                        "mood": {
                            "type": "string",
                            "enum": ["Smug", "Mocking", "Tilted", "Nervous", "Plotting", "Deadpan"]
                        },
                        "text": {
                            "type": "string",
                            "minLength": 0,
                            "maxLength": 24
                        }
                    },
                    "required": ["speak", "mood", "text"],
                    "additionalProperties": false
                }
            }
        }
    })
}

/// Validates and parses a raw OpenAI `/v1/chat/completions` JSON response body into [`BanterOutput`],
/// emitting a single-line runtime debug log (including `reasoning_content`) when `MAJJJ_LLM_DEBUG` is enabled.
fn parse_chat_completion_response_with_meta(
    body: &[u8],
    seat: Option<Seat>,
    persona_id: Option<PersonaId>,
) -> Result<BanterOutput, LlmError> {
    let (content, reasoning_content) = extract_completion_content(body, "chat completion")?;
    let output: BanterOutput =
        serde_json::from_str(content.trim()).map_err(|err| LlmError::InvalidResponse {
            reason: format!("结构化 {{ speak, mood, text }} 解析失败：{err}"),
        })?;
    if contains_thinking_tag(&output.text) {
        return Err(LlmError::ThinkingLeakage);
    }
    let text = if output.speak {
        let normalized = normalize_single_line_text(&output.text);
        if normalized.is_empty() {
            return Err(LlmError::EmptyBanterText);
        }
        clamp_banter_text_chars(normalized)
    } else {
        String::new()
    };
    let parsed = BanterOutput {
        speak: output.speak,
        mood: output.mood,
        text,
    };
    emit_banter_debug_log(seat, persona_id, &parsed, reasoning_content.as_deref());
    Ok(parsed)
}

#[cfg(test)]
fn parse_chat_completion_response(body: &[u8]) -> Result<BanterOutput, LlmError> {
    parse_chat_completion_response_with_meta(body, None, None)
}

#[derive(Debug, Deserialize)]
struct MemoryNoteJsonOutput {
    note: String,
}

fn build_memory_note_payload(model: &str, request: &MemoryNoteRequest) -> serde_json::Value {
    serde_json::json!({
        "model": model,
        "messages": [
            { "role": "system", "content": request.system_prompt },
            { "role": "user", "content": request.user_prompt }
        ],
        "temperature": request.temperature,
        "top_p": request.top_p,
        "max_tokens": request.max_tokens,
        "stream": false,
        "chat_template_kwargs": {
            "enable_thinking": false
        },
        "response_format": {
            "type": "json_schema",
            "json_schema": {
                "name": "persona_memory_note",
                "strict": true,
                "schema": {
                    "type": "object",
                    "properties": {
                        "note": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 48
                        }
                    },
                    "required": ["note"],
                    "additionalProperties": false
                }
            }
        }
    })
}

fn parse_memory_note_response(body: &[u8]) -> Result<String, LlmError> {
    let (content, _reasoning_content) =
        extract_completion_content(body, "memory note chat completion")?;
    let output: MemoryNoteJsonOutput =
        serde_json::from_str(content.trim()).map_err(|err| LlmError::InvalidResponse {
            reason: format!("结构化 {{ note }} 解析失败：{err}"),
        })?;
    if contains_thinking_tag(&output.note) {
        return Err(LlmError::ThinkingLeakage);
    }
    let note = normalize_grudge_note(&output.note);
    if note.is_empty() {
        return Err(LlmError::EmptyBanterText);
    }
    Ok(note)
}

impl OpenAiLlmClient {
    fn ensure_http_success(&self, status: StatusCode, body: &[u8]) -> Result<(), LlmError> {
        if status.is_success() {
            return Ok(());
        }
        Err(LlmError::HttpStatus {
            endpoint: self.endpoint.raw_normalized.clone(),
            status: status.as_u16(),
            body: format_http_error_snippet(body),
        })
    }

    async fn post_chat_completion(
        &self,
        payload: &serde_json::Value,
        serialize_label: &str,
    ) -> Result<Vec<u8>, LlmError> {
        let bytes = serde_json::to_vec(payload).map_err(|err| LlmError::InvalidResponse {
            reason: format!("{serialize_label}：{err}"),
        })?;
        let (status, body) = self
            .send_http(
                Method::POST,
                "/v1/chat/completions",
                Some(bytes),
                self.request_timeout,
            )
            .await?;
        self.ensure_http_success(status, &body)?;
        Ok(body)
    }
}

impl LlmClient for OpenAiLlmClient {
    fn endpoint(&self) -> &str {
        &self.endpoint.raw_normalized
    }

    fn health_check(&self) -> LlmFuture<'_, Result<LlmHealthStatus, LlmError>> {
        Box::pin(async move {
            let (health_status, health_body) = self
                .send_http(Method::GET, "/health", None, self.health_timeout)
                .await?;
            self.ensure_http_success(health_status, &health_body)?;
            if let Ok(parsed_health) = serde_json::from_slice::<HealthBody>(&health_body) {
                if let Some(status_text) = parsed_health.status {
                    if !status_text.eq_ignore_ascii_case("ok") {
                        return Err(LlmError::InvalidResponse {
                            reason: format!("/health 状态非就绪：{status_text}"),
                        });
                    }
                }
            }

            let (models_status, models_body) = self
                .send_http(Method::GET, "/v1/models", None, self.health_timeout)
                .await?;
            self.ensure_http_success(models_status, &models_body)?;
            let models: ModelsResponse =
                serde_json::from_slice(&models_body).map_err(|err| LlmError::InvalidResponse {
                    reason: format!("/v1/models JSON 解析失败：{err}"),
                })?;
            let Some(model_id) = models
                .data
                .into_iter()
                .map(|m| m.id.trim().to_string())
                .find(|id| !id.is_empty())
            else {
                return Err(LlmError::NoModelsAvailable {
                    endpoint: self.endpoint.raw_normalized.clone(),
                });
            };

            self.set_discovered_model(model_id.clone());
            Ok(LlmHealthStatus {
                endpoint: self.endpoint.raw_normalized.clone(),
                model_id,
            })
        })
    }

    fn generate_banter(
        &self,
        request: BanterGenerationRequest,
    ) -> LlmFuture<'_, Result<BanterOutput, LlmError>> {
        Box::pin(async move {
            let model = self.current_model();
            let payload = build_chat_completions_payload(&model, &request);
            let body = self
                .post_chat_completion(&payload, "序列化请求失败")
                .await?;
            parse_chat_completion_response_with_meta(&body, request.seat, request.persona_id)
        })
    }

    fn generate_memory_note(
        &self,
        request: MemoryNoteRequest,
    ) -> LlmFuture<'_, Result<String, LlmError>> {
        Box::pin(async move {
            let model = self.current_model();
            let payload = build_memory_note_payload(&model, &request);
            let body = self
                .post_chat_completion(&payload, "序列化记忆笔记请求失败")
                .await?;
            parse_memory_note_response(&body)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{
        build_chat_completions_payload, build_memory_note_payload, parse_chat_completion_response,
        parse_memory_note_response, resolve_llm_base_url, BanterGenerationRequest,
        BanterHistoryMessage, BanterOutput, LlmError, MemoryNoteRequest, OpenAiLlmClient,
        DEFAULT_LLM_BASE_URL,
    };
    use crate::persona::PersonaMood;

    #[test]
    fn resolve_llm_base_url_follows_cli_over_prefs_over_default() {
        assert_eq!(resolve_llm_base_url(None, None), DEFAULT_LLM_BASE_URL);
        assert_eq!(
            resolve_llm_base_url(Some("  "), Some("")),
            DEFAULT_LLM_BASE_URL
        );
        assert_eq!(
            resolve_llm_base_url(None, Some("http://192.168.5.99:8080")),
            "http://192.168.5.99:8080"
        );
        assert_eq!(
            resolve_llm_base_url(
                Some("http://127.0.0.1:18080"),
                Some("http://192.168.5.99:8080")
            ),
            "http://127.0.0.1:18080"
        );
    }

    #[test]
    fn openai_client_rejects_malformed_or_non_http_endpoints() {
        assert!(matches!(
            OpenAiLlmClient::new("https://192.168.5.50:8080"),
            Err(LlmError::InvalidEndpoint { .. })
        ));
        assert!(matches!(
            OpenAiLlmClient::new("192.168.5.50:8080"),
            Err(LlmError::InvalidEndpoint { .. })
        ));
        assert!(matches!(
            OpenAiLlmClient::new("http://"),
            Err(LlmError::InvalidEndpoint { .. })
        ));
        assert!(matches!(
            OpenAiLlmClient::new("http://192.168.5.50:notaport"),
            Err(LlmError::InvalidEndpoint { .. })
        ));

        let ok = OpenAiLlmClient::new("http://192.168.5.50:8080/").expect("valid URL");
        assert_eq!(ok.endpoint.raw_normalized, "http://192.168.5.50:8080");
        let ipv6 = OpenAiLlmClient::new("http://[::1]:8080/proxy/").expect("valid IPv6 URL");
        assert_eq!(ipv6.endpoint.raw_normalized, "http://[::1]:8080/proxy");
        assert_eq!(ipv6.endpoint.path_for("/health"), "/proxy/health");
    }

    #[test]
    fn request_payload_enables_thinking_and_enforces_speak_mood_text_schema() {
        assert_eq!(
            super::DEFAULT_REQUEST_TIMEOUT,
            std::time::Duration::from_secs(20)
        );
        let req = BanterGenerationRequest::new("system rules", "user event");
        assert_eq!(req.max_tokens, 512);
        let json = build_chat_completions_payload("Qwen3.5-9B-Q5_K_M", &req);

        assert_eq!(json["model"], "Qwen3.5-9B-Q5_K_M");
        assert_eq!(json["stream"], false);
        assert_eq!(json["max_tokens"], 512);
        assert_eq!(json["chat_template_kwargs"]["enable_thinking"], true);
        assert_eq!(json["response_format"]["type"], "json_schema");
        assert_eq!(json["response_format"]["json_schema"]["strict"], true);
        let schema = &json["response_format"]["json_schema"]["schema"];
        assert_eq!(schema["additionalProperties"], false);
        assert_eq!(
            schema["required"],
            serde_json::json!(["speak", "mood", "text"])
        );
        assert_eq!(schema["properties"]["speak"]["type"], "boolean");
        assert_eq!(schema["properties"]["text"]["minLength"], 0);
        assert_eq!(schema["properties"]["text"]["maxLength"], 24);
        let moods = schema["properties"]["mood"]["enum"]
            .as_array()
            .expect("mood enum array");
        assert_eq!(moods.len(), 6);
        assert!((json["temperature"].as_f64().unwrap() - 0.9).abs() < 1e-4);
        assert!((json["top_p"].as_f64().unwrap() - 0.9).abs() < 1e-4);
        assert!((json["presence_penalty"].as_f64().unwrap() - 0.4).abs() < 1e-4);
        assert!((json["repeat_penalty"].as_f64().unwrap() - 1.1).abs() < 1e-4);
    }

    #[test]
    fn request_payload_enforces_strict_multiturn_alternation_and_merges_trailing_user() {
        fn assert_strict_alternation(payload: &serde_json::Value) -> &Vec<serde_json::Value> {
            let messages = payload["messages"].as_array().expect("messages array");
            assert!(
                messages.len() >= 2 && messages.len().is_multiple_of(2),
                "{messages:?}"
            );
            assert_eq!(messages[0]["role"], "system");
            for (idx, msg) in messages.iter().enumerate() {
                let obj = msg.as_object().expect("message object");
                assert!(
                    !obj.contains_key("reasoning_content"),
                    "history must never carry reasoning_content: {msg:?}"
                );
                assert_eq!(
                    obj.len(),
                    2,
                    "message must only carry role & content: {msg:?}"
                );
                if idx > 0 {
                    let expected_role = if idx % 2 == 1 { "user" } else { "assistant" };
                    assert_eq!(
                        msg["role"], expected_role,
                        "bad role at {idx}: {messages:?}"
                    );
                }
            }
            messages
        }

        // 1. Empty history -> [system, user]
        let empty_req = BanterGenerationRequest::new("sys", "now-prompt");
        let empty_payload = build_chat_completions_payload("Qwen3.5-9B", &empty_req);
        let msgs = assert_strict_alternation(&empty_payload);
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[1]["content"], "now-prompt");

        // 2. Trailing user history (e.g. other seats spoke, self never spoke) -> merged into final user
        let trailing_user_req =
            BanterGenerationRequest::new("sys", "current-scene").with_history(vec![
                BanterHistoryMessage::user("上家 小王：「发财来了」"),
                BanterHistoryMessage::user("对门 小晚：「这北风真冷」"),
            ]);
        let trailing_payload = build_chat_completions_payload("Qwen3.5-9B", &trailing_user_req);
        let msgs = assert_strict_alternation(&trailing_payload);
        assert_eq!(msgs.len(), 2);
        let merged = msgs[1]["content"].as_str().expect("merged user string");
        assert!(merged.contains("上家 小王：「发财来了」"), "{merged}");
        assert!(merged.contains("对门 小晚：「这北风真冷」"), "{merged}");
        assert!(merged.ends_with("current-scene"), "{merged}");

        // 3. Alternating user -> assistant + trailing user -> [system, user, assistant, user]
        let mixed_req = BanterGenerationRequest::new("sys", "current-scene").with_history(vec![
            BanterHistoryMessage::user("上家 小王：「起手顺」"),
            BanterHistoryMessage::assistant(r#"{"speak":true,"mood":"Mocking","text":"别吹早了"}"#),
            BanterHistoryMessage::user("下家 老陈：「我也听牌了」"),
        ]);
        let mixed_payload = build_chat_completions_payload("Qwen3.5-9B", &mixed_req);
        let msgs = assert_strict_alternation(&mixed_payload);
        assert_eq!(msgs.len(), 4);
        assert_eq!(msgs[1]["content"], "上家 小王：「起手顺」");
        assert_eq!(
            msgs[2]["content"],
            r#"{"speak":true,"mood":"Mocking","text":"别吹早了"}"#
        );
        assert!(msgs[3]["content"]
            .as_str()
            .unwrap()
            .contains("下家 老陈：「我也听牌了」"));
        assert!(msgs[3]["content"]
            .as_str()
            .unwrap()
            .ends_with("current-scene"));

        // 4. Leading assistant and consecutive assistants -> bridged with minimal user turns
        let consecutive_assistant_req = BanterGenerationRequest::new("sys", "current-scene")
            .with_history(vec![
                BanterHistoryMessage::assistant(
                    r#"{"speak":true,"mood":"Smug","text":"先声夺人"}"#,
                ),
                BanterHistoryMessage::assistant(
                    r#"{"speak":true,"mood":"Plotting","text":"再补一句"}"#,
                ),
            ]);
        let bridged_payload =
            build_chat_completions_payload("Qwen3.5-9B", &consecutive_assistant_req);
        let msgs = assert_strict_alternation(&bridged_payload);
        assert_eq!(msgs.len(), 6);
        assert_eq!(
            msgs[2]["content"],
            r#"{"speak":true,"mood":"Smug","text":"先声夺人"}"#
        );
        assert_eq!(
            msgs[4]["content"],
            r#"{"speak":true,"mood":"Plotting","text":"再补一句"}"#
        );
        assert_eq!(msgs[5]["content"], "current-scene");
    }

    #[test]
    fn response_parser_handles_reasoning_content_speak_flag_runaway_length_and_think_tags() {
        // 1. speak: true with reasoning_content succeeds cleanly
        let valid = r#"{"choices":[{"message":{"content":"{\"speak\":true,\"mood\":\"Smug\",\"text\":\"  这把速攻直接收菜！\\n还想拦我？ \"}","reasoning_content":"我刚听牌且手气正顺，顺势得意一句"}}]}"#.as_bytes();
        let parsed = parse_chat_completion_response(valid).expect("valid response with reasoning");
        assert_eq!(
            parsed,
            BanterOutput {
                speak: true,
                mood: PersonaMood::Smug,
                text: "这把速攻直接收菜！ 还想拦我？".to_string(),
            }
        );

        // 1b. Single-character speak: true interjections pass cleanly
        for single_char in ["哇", "嘶"] {
            let body = serde_json::json!({
                "choices": [{
                    "message": {
                        "content": serde_json::json!({
                            "speak": true,
                            "mood": "Nervous",
                            "text": single_char,
                        }).to_string()
                    }
                }]
            })
            .to_string();
            let parsed_single = parse_chat_completion_response(body.as_bytes())
                .expect("1-char speak: true must be allowed");
            assert_eq!(
                parsed_single,
                BanterOutput {
                    speak: true,
                    mood: PersonaMood::Nervous,
                    text: single_char.to_string(),
                }
            );
        }

        // 1c. Legitimate reply containing "切" passes through verbatim without filtering
        let with_qie = r#"{"choices":[{"message":{"content":"{\"speak\":true,\"mood\":\"Mocking\",\"text\":\"切，这也能胡？\"}"}}]}"#.as_bytes();
        assert_eq!(
            parse_chat_completion_response(with_qie)
                .expect("valid text containing 切 must pass untouched"),
            BanterOutput {
                speak: true,
                mood: PersonaMood::Mocking,
                text: "切，这也能胡？".to_string(),
            }
        );

        // 2. speak: false with empty text and reasoning_content succeeds cleanly
        let silent = r#"{"choices":[{"message":{"content":"{\"speak\":false,\"mood\":\"Plotting\",\"text\":\"\"}","reasoning_content":"场面平淡先憋着不说话，暗中观察"}}]}"#.as_bytes();
        assert_eq!(
            parse_chat_completion_response(silent).expect("silent mood update"),
            BanterOutput {
                speak: false,
                mood: PersonaMood::Plotting,
                text: String::new(),
            }
        );

        // 3. speak: false normalizes whitespace/stray text to empty string
        let silent_whitespace = r#"{"choices":[{"message":{"content":"{\"speak\":false,\"mood\":\"Nervous\",\"text\":\"   先不说  \"}"}}]}"#.as_bytes();
        assert_eq!(
            parse_chat_completion_response(silent_whitespace).expect("silent normalizes text"),
            BanterOutput {
                speak: false,
                mood: PersonaMood::Nervous,
                text: String::new(),
            }
        );

        // 4. speak: true with > 20 Unicode scalar chars is safely clamped to 20 chars
        let runaway_text = "一二三四五六七八九十".repeat(3); // 30 chars
        let runaway_json = serde_json::json!({
            "choices": [{
                "message": {
                    "content": serde_json::json!({
                        "speak": true,
                        "mood": "Tilted",
                        "text": runaway_text,
                    }).to_string()
                }
            }]
        })
        .to_string();
        let clamped = parse_chat_completion_response(runaway_json.as_bytes())
            .expect("runaway banter text should be safely clamped");
        assert!(clamped.speak);
        assert_eq!(clamped.mood, PersonaMood::Tilted);
        assert_eq!(clamped.text.chars().count(), 20);
        assert_eq!(clamped.text, "一二三四五六七八九十".repeat(2));

        // 5. <think> tags leaked in content or text are still rejected
        let think_tag = r#"{"choices":[{"message":{"content":"<think>hmm</think>{\"speak\":true,\"mood\":\"Smug\",\"text\":\"你好\"}"}}]}"#.as_bytes();
        assert_eq!(
            parse_chat_completion_response(think_tag),
            Err(LlmError::ThinkingLeakage)
        );

        let think_inside_text = r#"{"choices":[{"message":{"content":"{\"speak\":true,\"mood\":\"Tilted\",\"text\":\"<think>oops</think>破防了\"}"}}]}"#.as_bytes();
        assert_eq!(
            parse_chat_completion_response(think_inside_text),
            Err(LlmError::ThinkingLeakage)
        );

        let think_inside_silent_text = r#"{"choices":[{"message":{"content":"{\"speak\":false,\"mood\":\"Deadpan\",\"text\":\"</think>\"}"}}]}"#.as_bytes();
        assert_eq!(
            parse_chat_completion_response(think_inside_silent_text),
            Err(LlmError::ThinkingLeakage)
        );

        // 6. speak: true with empty text is rejected
        let empty_text = r#"{"choices":[{"message":{"content":"{\"speak\":true,\"mood\":\"Deadpan\",\"text\":\"   \\n  \"}"}}]}"#.as_bytes();
        assert_eq!(
            parse_chat_completion_response(empty_text),
            Err(LlmError::EmptyBanterText)
        );

        // 7. Missing speak field or invalid mood is rejected
        let missing_speak =
            r#"{"choices":[{"message":{"content":"{\"mood\":\"Smug\",\"text\":\"缺字段\"}"}}]}"#
                .as_bytes();
        assert!(matches!(
            parse_chat_completion_response(missing_speak),
            Err(LlmError::InvalidResponse { .. })
        ));

        let invalid_mood = r#"{"choices":[{"message":{"content":"{\"speak\":true,\"mood\":\"Furious\",\"text\":\"气死了\"}"}}]}"#
            .as_bytes();
        assert!(matches!(
            parse_chat_completion_response(invalid_mood),
            Err(LlmError::InvalidResponse { .. })
        ));
    }

    #[test]
    fn memory_note_payload_and_parser_disable_thinking_and_clamp_to_thirty_chars() {
        let req = MemoryNoteRequest::new("system note", "user note");
        let payload = build_memory_note_payload("Qwen3.5-9B-Q5_K_M", &req);
        assert_eq!(payload["chat_template_kwargs"]["enable_thinking"], false);
        assert_eq!(payload["response_format"]["type"], "json_schema");
        assert_eq!(
            payload["response_format"]["json_schema"]["name"],
            "persona_memory_note"
        );

        let long_raw = r#"{"choices":[{"message":{"content":"{\"note\":\"  小王上回清一色自摸把我打得怀疑人生，下次见他必须先扣住他的万子绝不留情面  \"}"}}]}"#
            .as_bytes();
        let parsed = parse_memory_note_response(long_raw).expect("valid memory note");
        assert_eq!(parsed.chars().count(), 30);

        let thinking =
            r#"{"choices":[{"message":{"content":"<think>x</think>{\"note\":\"记住小王\"}"}}]}"#
                .as_bytes();
        assert_eq!(
            parse_memory_note_response(thinking),
            Err(LlmError::ThinkingLeakage)
        );
    }

    #[test]
    fn banter_debug_log_formats_single_line_with_reasoning_content_speak_and_metadata() {
        use mahjong_core::Seat;

        use super::{format_banter_debug_log, is_truthy_env_flag, MAX_DEBUG_REASONING_CHARS};
        use crate::persona::PersonaId;

        for truthy in ["1", "true", "TRUE", "yes", "on", " 1 "] {
            assert!(is_truthy_env_flag(truthy), "expected truthy for {truthy:?}");
        }
        for falsy in ["", "0", "false", "no", "off", "maybe"] {
            assert!(!is_truthy_env_flag(falsy), "expected falsy for {falsy:?}");
        }

        let spoken = BanterOutput::spoken(PersonaMood::Smug, "稳得很！");
        let spoken_line = format_banter_debug_log(
            Some(Seat::South),
            Some(PersonaId::QuickHothead),
            &spoken,
            Some("刚听牌\n进张很宽，顺势得意一句"),
        );
        assert!(
            !spoken_line.contains('\n'),
            "debug log must be single-line: {spoken_line}"
        );
        assert!(spoken_line.contains("seat=South"));
        assert!(spoken_line.contains("persona_id=QuickHothead"));
        assert!(spoken_line.contains("speak=true"));
        assert!(spoken_line.contains("mood=Smug"));
        assert!(spoken_line.contains("稳得很！"));
        assert!(spoken_line.contains("reasoning_chars=15"));
        assert!(spoken_line.contains("reasoning_content=\"刚听牌 进张很宽，顺势得意一句\""));

        let silent = BanterOutput::silent(PersonaMood::Plotting);
        let long_reasoning = "思".repeat(MAX_DEBUG_REASONING_CHARS + 30);
        let silent_line = format_banter_debug_log(
            Some(Seat::West),
            Some(PersonaId::TeaSarcasm),
            &silent,
            Some(&long_reasoning),
        );
        assert!(!silent_line.contains('\n'));
        assert!(silent_line.contains("seat=West"));
        assert!(silent_line.contains("persona_id=TeaSarcasm"));
        assert!(silent_line.contains("speak=false"));
        assert!(silent_line.contains("mood=Plotting"));
        assert!(silent_line.contains(&format!(
            "reasoning_chars={}",
            MAX_DEBUG_REASONING_CHARS + 30
        )));
        assert!(silent_line.contains("...\""));
    }
}
