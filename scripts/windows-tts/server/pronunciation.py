"""Declarative, extensible contextual pronunciation preprocessor for LAN TTS.

Rewrites context-dependent polyphones ONLY inside the synthesis text sent to
configured TTS inference backends, never mutating client-visible table text.
"""

from __future__ import annotations

from dataclasses import dataclass
import re
from typing import Dict, Mapping, Sequence, Tuple
import unicodedata

from backends import BACKEND_QWEN3_BASE_CLONE, BACKEND_QWEN3_CUSTOM_VOICE

QWEN3_TING_4TH_TONE = unicodedata.normalize("NFC", "t\u00ecng")

_TILE_RANK_DIGIT_TO_ZH: Dict[str, str] = {
    "1": "一",
    "2": "二",
    "3": "三",
    "4": "四",
    "5": "五",
    "6": "六",
    "7": "七",
    "8": "八",
    "9": "九",
}
_TILE_SUITS = frozenset("万条筒饼索")


@dataclass(frozen=True)
class PronunciationRule:
    """Declarative contextual pronunciation rewrite rule for a single target."""

    rule_id: str
    target: str
    context_patterns: Tuple[str, ...]
    backend_replacements: Mapping[str, str]
    exempt_patterns: Tuple[str, ...] = ()
    normalize_trailing_tile_digit: bool = False


class _CompiledRule:
    def __init__(self, rule: PronunciationRule) -> None:
        if not rule.rule_id or not rule.rule_id.strip():
            raise ValueError("PronunciationRule.rule_id must not be empty")
        if not rule.target:
            raise ValueError(f"PronunciationRule '{rule.rule_id}' target must not be empty")
        self.rule = rule
        self.target = rule.target
        self.context_regexes = tuple(re.compile(pattern) for pattern in rule.context_patterns)
        self.exempt_regexes = tuple(re.compile(pattern) for pattern in rule.exempt_patterns)
        self.backend_replacements: Dict[str, str] = {
            backend.strip().lower(): unicodedata.normalize("NFC", replacement)
            for backend, replacement in rule.backend_replacements.items()
        }

    def apply(self, text: str, *, normalized_backend: str) -> str:
        replacement = self.backend_replacements.get(normalized_backend)
        if replacement is None or self.target not in text:
            return text

        exempt_spans = [
            match.span()
            for regex in self.exempt_regexes
            for match in regex.finditer(text)
        ]

        target_spans: set[Tuple[int, int]] = set()
        for regex in self.context_regexes:
            for match in regex.finditer(text):
                start, end = match.span("target")
                if any(ex_start <= start and end <= ex_end for ex_start, ex_end in exempt_spans):
                    continue
                target_spans.add((start, end))

        if not target_spans:
            return text

        ordered_spans = sorted(target_spans)
        parts: list[str] = []
        cursor = 0
        for start, end in ordered_spans:
            if start < cursor:
                continue
            parts.append(text[cursor:start])
            parts.append(replacement)
            if (
                self.rule.normalize_trailing_tile_digit
                and end + 1 < len(text)
                and text[end] in _TILE_RANK_DIGIT_TO_ZH
                and text[end + 1] in _TILE_SUITS
            ):
                parts.append(_TILE_RANK_DIGIT_TO_ZH[text[end]])
                cursor = end + 1
            else:
                cursor = end
        parts.append(text[cursor:])
        return "".join(parts)


DEFAULT_PRONUNCIATION_RULES: Tuple[PronunciationRule, ...] = (
    PronunciationRule(
        rule_id="mahjong_ting_4th_tone",
        target="听",
        context_patterns=(
            # Direct mahjong compounds: 听牌 / 听口 / 听胡 / 听张 / 听啥
            r"(?P<target>听)(?:牌|口|胡|张|啥)",
            # Count / interrogative wait expressions: 听几张 / 听一张 / 听哪张 / 听几门 / 听几口
            r"(?P<target>听)(?:几|多少|哪|哪些|一|两|二|三|四|五|六|七|八|九|多|好几|好多|个)?(?:张|门|口|牌)",
            # Specific suited tile wait: 听三万 / 听五条 / 听3万 / 听8筒
            r"(?P<target>听)[一二三四五六七八九1-9][万条筒饼索]",
            # Specific honor tile or wait shape: 听红中 / 听白板 / 听对倒 / 听绝张
            r"(?P<target>听)(?:红中|发财|白板|东风|南风|西风|北风|绝张|生张|熟张|边张|嵌张|坎张|对倒|单钓|单调|双碰|两面|独张|幺鸡)",
            # Clause-final / modal-particle completion: 我都听了 / 你听了吗？ / 你听了没？
            r"(?P<target>听)了(?=$|[，。！？、；：,.!?~～…—\s吗没呢吧啊呀哦嘛呗哈])",
            # Standalone or clause-final / modal-particle baoting call:
            # 听 / 听！ / 嘿嘿，听！ / 切，听啦！ / 哎呀我先听咯~ / 我听！ / 哈哈听咯 / 老子听啦
            r"(?P<target>听)(?:[啦咯喽啰呀啊哦喔呢吧嘛呗哈嘞咧呐]+)?(?=$|[，。！？、；：,.!?~～…—\s”」』）》\"'])",
            # Mahjong prefixes (character class keeps colloquial form without literal glossary token)
            r"[报上叫单卡独暗明默](?P<target>听)",
            r"(?:绝张|边张|嵌张|坎张)(?P<target>听)",
            # Contrastive 胡/听 expressions
            r"胡[/、和与](?P<target>听)",
            r"(?P<target>听)[/、和与]胡",
            r"先(?P<target>听)[再后就]胡",
            r"只(?P<target>听)不胡",
            r"能(?P<target>听)能胡",
        ),
        exempt_patterns=(
            # Everyday 1st-tone prefixes: 好听 / 难听 / 动听 / 中听 / 耐听 / 打听 / 偷听 / 旁听 / 倾听 / 聆听 / 收听 / 试听 / 视听 / 耸听 / 爱听
            r"[好难动中耐打偷旁倾聆收试视耸爱]听",
            # Reduplicated everyday listening: 听听 / 你听听 / 听听吧
            r"听听",
            # Prohibitive / negative everyday listening: 别听 / 不听 (unless followed by mahjong 牌/口/胡/张)
            r"[别不]听(?![牌口胡张])",
            # Negated listening: 没听清 / 没听见 / 没听懂 / 没听说 / 没听出 / 没听过 / 没听到 / 没听完
            r"没听(?:清|见|懂|说|出|过|到|完|明白)",
            # Explicit everyday 1st-tone compounds & idioms
            r"听(?:[哥姐叔爷爸妈老我你][^，。！？、；：,.!?]{0,2}一句|说|[你我他她咱谁]的|着|起来|清|不见|见|懂|话|从|完|出|得|不(?!胡)|人|谁|劝|声|歌|曲|众|觉|力|令|命|之任之|天由命)",
            # Everyday 听了 + duration/object/clause continuation
            r"听了(?:半天|半晌|一句|几句|这话|那话|他|她|你|我|就|都|真|想|直|个)",
        ),
        backend_replacements={
            BACKEND_QWEN3_CUSTOM_VOICE: QWEN3_TING_4TH_TONE,
            BACKEND_QWEN3_BASE_CLONE: QWEN3_TING_4TH_TONE,
        },
        normalize_trailing_tile_digit=True,
    ),
)


class PronunciationPreprocessor:
    """Applies an ordered declarative table of contextual pronunciation rules."""

    def __init__(
        self,
        rules: Sequence[PronunciationRule] = DEFAULT_PRONUNCIATION_RULES,
    ) -> None:
        self._rules = tuple(_CompiledRule(rule) for rule in rules)

    @property
    def rules(self) -> Tuple[PronunciationRule, ...]:
        return tuple(compiled.rule for compiled in self._rules)

    def preprocess(self, text: str, *, backend_name: str) -> str:
        if not text:
            return text
        normalized_backend = (backend_name or "").strip().lower()
        result = text
        for compiled in self._rules:
            result = compiled.apply(result, normalized_backend=normalized_backend)
        return result


DEFAULT_PRONUNCIATION_PREPROCESSOR = PronunciationPreprocessor()


def preprocess_synthesis_text(text: str, *, backend_name: str) -> str:
    """Preprocess synthesis text using the default declarative rule table."""
    return DEFAULT_PRONUNCIATION_PREPROCESSOR.preprocess(text, backend_name=backend_name)
