export const DEFAULT_MODELS = {
  image: "gemini-nano-banana-2.1",
  music: "lyria-3.5",
  video: "gemini-omni-1.2-flash",
};

export const KNOWN_MODELS_BY_MODALITY = {
  image: [
    "gemini-nano-banana-2.1",
    "gemini-3.1-flash-image",
    "gemini-3.1-flash-lite-image",
    "gemini-3-pro-image",
    "nano-banana-pro-preview",
  ],
  music: ["lyria-3.5", "lyria-3-pro-preview", "lyria-3-clip-preview"],
  video: ["gemini-omni-1.2-flash", "gemini-omni-1.1-flash", "gemini-omni-flash-preview"],
};

export const ALL_SECTIONS = [
  "app-icon",
  "table-felt",
  "lobby-bg",
  "persona",
  "calligraphy",
  "bgm",
  "stingers",
  "foley",
];

export const ART_DIRECTION_BASE =
  "Deep teal and warm amber neo-Chinese luxury mahjong parlor palette (#0F3D39 deep jade velvet, #D4A44C burnished antique gold, #FFF6E6 warm ivory highlights), modern urban Chinese comic impasto painting style with crisp silhouette, tactile brushwork, rich materiality, zero watermark, zero UI chrome";

export const PERSONAS = [
  {
    id: "QuickHothead",
    name: "大川",
    accentHex: "#E85D3F",
    bgHex: "#4D1D17",
    archetype:
      "energetic young Sichuan streetwear guy in his mid-20s, tousled spiky dark hair, fiery vermilion-orange bomber jacket over dark tee, bold expressive eyebrows, confident warm-hearted hothead",
  },
  {
    id: "TeaSarcasm",
    name: "小晚",
    accentHex: "#3DB88E",
    bgHex: "#143A32",
    archetype:
      "graceful sharp-witted young woman in her late-20s, sleek black bob hair with subtle jade hairpin, modern neo-Chinese emerald-teal mandarin-collar blouse with subtle gold trim, poised fox-like eyes",
  },
  {
    id: "StubbornBlamer",
    name: "大鹏",
    accentHex: "#4B86E8",
    bgHex: "#182C4C",
    archetype:
      "cool laid-back Beijing guy around 30, short neat dark hair, light stubbled jaw, cobalt-blue layered overshirt with amber stitching, witty stubborn charm",
  },
  {
    id: "ChaosInstigator",
    name: "小桃",
    accentHex: "#F0A830",
    bgHex: "#432813",
    archetype:
      "lively playful girl in her early-20s, high bun twin-strand dark-chestnut hair, retro amber-gold wireless headphones around neck, cozy mustard-gold modern knit vest over white shirt, sparkling mischievous eyes",
  },
  {
    id: "TiltedMaster",
    name: "老陈",
    accentHex: "#C9485B",
    bgHex: "#451924",
    archetype:
      "proud seasoned uncle in his late-40s, salt-and-pepper swept-back hair, dignified crimson-burgundy vintage Chinese quilted vest with brass frogs over dark shirt, thick expressive brows, classic veteran aura",
  },
];

export const PERSONA_MOODS = [
  {
    id: "Smug",
    label: "得意欠揍",
    shortLabel: "得意",
    expressionPrompt:
      "cocky triumphant smirk, one raised eyebrow, gleaming confident eyes, subtle golden sparkle accent in background",
  },
  {
    id: "Mocking",
    label: "阴阳嘲讽",
    shortLabel: "阴阳",
    expressionPrompt:
      "sly side-eye half-lidded gaze, polite yet razor-sharp ironic micro-smile, teasing superior poise",
  },
  {
    id: "Tilted",
    label: "红温破防",
    shortLabel: "红温",
    expressionPrompt:
      "flushed crimson cheeks, furrowed angry brows, wide exasperated eyes, comical steam-venting heat aura around temples",
  },
  {
    id: "Nervous",
    label: "心虚紧绷",
    shortLabel: "心虚",
    expressionPrompt:
      "guilty tense sweatdrop near temple, darting cautious eyes, tightly pursed awkward smile, stiff shoulders",
  },
  {
    id: "Plotting",
    label: "阴险憋大招",
    shortLabel: "憋招",
    expressionPrompt:
      "narrowed calculating eyes, dramatic warm under-lighting across lower face, subtle secretive grin plotting a huge hand",
  },
  {
    id: "Deadpan",
    label: "无语装淡定",
    shortLabel: "淡定",
    expressionPrompt:
      "utterly flat unimpressed blank stare, half-closed tired eyes, straight deadpan mouth pretending total calm",
  },
];

export const CALLIGRAPHY_EMBLEMS = [
  {
    id: "pon",
    label: "碰",
    aspectRatio: "1:1",
    imageSize: "1K",
    prompt:
      "Bold expressive Chinese brush calligraphy character '碰' painted in blazing vermilion-red lacquer and burnished gold leaf rim with dynamic comic ink splash and subtle spark ring, centered isolated on a flat uniform solid chroma green (#00FF00) background for clean matte keying, crisp clean edges, no extra text, no watermark",
  },
  {
    id: "exposed_kong",
    label: "明杠",
    aspectRatio: "16:9",
    imageSize: "1K",
    prompt:
      "Bold dynamic Chinese brush calligraphy characters '明杠' painted in luminous jade-cyan energy glow and antique gold contour with sharp directional ink slash, centered isolated on a flat uniform solid chroma green (#00FF00) background for clean alpha cutout, crisp edges, no watermark",
  },
  {
    id: "added_kong",
    label: "补杠",
    aspectRatio: "16:9",
    imageSize: "1K",
    prompt:
      "Bold dynamic Chinese brush calligraphy characters '补杠' painted in turquoise-jade ink with forged gold lightning highlight and crisp comic ink burst, centered isolated on a flat uniform solid chroma green (#00FF00) background for clean alpha cutout, no watermark",
  },
  {
    id: "concealed_kong",
    label: "暗杠",
    aspectRatio: "16:9",
    imageSize: "1K",
    prompt:
      "Mysterious commanding Chinese brush calligraphy characters '暗杠' painted in deep obsidian-teal ink edged with gleaming antique gold and violet-jade aura wisps, centered isolated on a flat uniform solid chroma green (#00FF00) background for clean alpha cutout, no watermark",
  },
  {
    id: "hu_zimo",
    label: "自摸",
    aspectRatio: "16:9",
    imageSize: "2K",
    prompt:
      "Grand celebratory Chinese brush calligraphy characters '自摸' forged in radiant molten gold and cinnabar crimson with swirling gold-leaf energy halo and dramatic ink brushstrokes, centered isolated on a flat uniform solid chroma green (#00FF00) background for clean alpha cutout, no watermark",
  },
  {
    id: "hu_ron",
    label: "胡",
    aspectRatio: "1:1",
    imageSize: "2K",
    prompt:
      "Iconic triumphant Chinese brush calligraphy character '胡' in gleaming imperial gold and scarlet lacquer stamp accent with dynamic sunburst ink ring, centered isolated on a flat uniform solid chroma green (#00FF00) background for clean alpha cutout, no watermark",
  },
  {
    id: "rob_kong",
    label: "抢杠胡",
    aspectRatio: "16:9",
    imageSize: "2K",
    prompt:
      "Electrifying dramatic Chinese brush calligraphy characters '抢杠胡' in blazing crimson-gold with crackling golden lightning arcs and bold slashing brushwork, centered isolated on a flat uniform solid chroma green (#00FF00) background for clean alpha cutout, no watermark",
  },
  {
    id: "multi_ron",
    label: "一炮多响",
    aspectRatio: "16:9",
    imageSize: "2K",
    prompt:
      "Majestic wide gilded seal emblem with bold Chinese brush calligraphy characters '一炮多响' in imperial gold leaf, vermilion seal trim, and radiating double-ring shockwave calligraphy, centered isolated on a flat uniform solid chroma green (#00FF00) background for clean alpha cutout, no watermark",
  },
  {
    id: "draw_game",
    label: "荒庄",
    aspectRatio: "16:9",
    imageSize: "1K",
    prompt:
      "Restrained poetic Chinese dry-brush calligraphy characters '荒庄' in pale silver-ash ink with delicate dispersing mist wisps and subtle muted bronze border, calm understated tone, centered isolated on a flat uniform solid chroma green (#00FF00) background for clean alpha cutout, no watermark",
  },
];

export const BGM_TRACKS = [
  {
    id: "tea_lounge",
    title: "雀室茶韵",
    style: "新中式 Lo-Fi 爵士",
    prompt:
      "Seamless loopable pure instrumental neo-Chinese Lo-Fi jazz background music for a cozy late-evening mahjong tea parlor, warm mellow Rhodes electric piano chords, delicate pentatonic guzheng plucks, soft brushed snare drums, gentle upright bass groove, relaxed unhurried 82 BPM tempo, no vocals, no abrupt intro or ending so the track loops smoothly",
  },
  {
    id: "night_banquet",
    title: "夜宴微醺",
    style: "复古海派/港风爵士",
    prompt:
      "Seamless loopable pure instrumental vintage Shanghai and Hong Kong lounge jazz background music for an elegant warm-amber mahjong parlor, velvet muted trumpet phrases, warm vibraphone shimmer, walking acoustic double bass, subtle jazz brush kit, smooth sophisticated 88 BPM sway, no vocals, steady seamless loopable phrasing",
  },
];

export const AUDIO_STINGERS = [
  {
    id: "win_tier_1",
    label: "0–1 番利落金印音刺",
    prompt:
      "Short crisp 1-second Chinese pentatonic victory audio stinger, bright jade chime and brisk guzheng upward arpeggio resolving on a warm major chord, clean dry ending, no vocals",
  },
  {
    id: "win_tier_2",
    label: "2–3 番双层光环音刺",
    prompt:
      "Short 1.5-second celebratory Chinese orchestral and jazz-fusion win stinger, resonant drum accent, sweeping guzheng and erhu harmony swell with sparkling bell flourish, crisp impact, no vocals",
  },
  {
    id: "win_tier_3",
    label: "4 番封顶大演出音刺",
    prompt:
      "Short epic 2-second grand Chinese ceremonial triumph stinger, thunderous taiko drum strike, shimmering brass gong bloom, soaring pentatonic strings and golden chime cascade, cinematic mahjong grand win climax, no vocals",
  },
  {
    id: "meld_pon",
    label: "碰气势尾音",
    prompt:
      "Ultra-short punchy 0.5-second percussive accent stinger, crisp Chinese woodblock snap paired with tight bamboo clack and warm low drum punch, dry studio recording, no melody loop, no vocals",
  },
  {
    id: "meld_kong",
    label: "杠气势尾音",
    prompt:
      "Short dramatic 0.7-second percussive accent stinger, deep resonant Chinese drum strike with bright metallic cymbal shimmer tail, crisp impact, no vocals",
  },
  {
    id: "draw_game",
    label: "荒庄淡墨音刺",
    prompt:
      "Short restrained 0.8-second mellow descending pentatonic cadence on muted bronze bell and soft wooden chime, calm neutral closure without harsh dissonance, no vocals",
  },
  {
    id: "confirm",
    label: "开局确认音刺",
    prompt:
      "Ultra-short refined 0.35-second warm jade bell chime confirmation tone with subtle wooden resonance, clean luxury lounge feel, no vocals",
  },
];

export const FOLEY_CLIPS = [
  {
    id: "tile_draw_slide",
    label: "摸牌 / 点选轻触拟音",
    aspectRatio: "16:9",
    resolution: "720p",
    prompt:
      "Static close-up studio recording of a hand gently sliding and lifting thick carved ivory-jade mahjong tiles one by one on a dark teal velvet table, quiet acoustic booth with zero background music or speech, crisp authentic ceramic-bone clicks and soft felt brush foley",
  },
  {
    id: "tile_discard_light",
    label: "摸打轻放拟音",
    aspectRatio: "16:9",
    resolution: "720p",
    prompt:
      "Static close-up studio recording of fingers placing individual thick carved mahjong tiles lightly and neatly onto a padded dark velvet mahjong mat at 1-second intervals, completely silent studio with zero music or voices, crisp gentle ceramic tile tap foley",
  },
  {
    id: "tile_discard_heavy",
    label: "手打重拍 / 亮牌拍桌拟音",
    aspectRatio: "16:9",
    resolution: "720p",
    prompt:
      "Static close-up studio recording of decisive crisp mahjong tile slams and three-tile meld reveals firmly pressed onto a thick velvet-covered wooden mahjong table at 1-second intervals, quiet dry studio with zero music or voices, punchy authentic bone-jade clack and warm wooden table thud foley",
  },
  {
    id: "tile_suspense_clink",
    label: "补杠悬念 / 行动提示拟音",
    aspectRatio: "16:9",
    resolution: "720p",
    prompt:
      "Static close-up studio recording of two thick jade mahjong tiles lightly tapped edge-to-edge with a poised resonant ceramic ring in a quiet acoustic booth, zero music or voices, sharp clean crystalline clink foley",
  },
];

export const SFX_SLOTS = [
  { id: "hover", label: "悬停轻触", category: "foley", variantsHint: "1 变体" },
  { id: "select", label: "选牌提起", category: "foley", variantsHint: "1 变体" },
  { id: "action_prompt", label: "操作提示", category: "foley", variantsHint: "1 变体" },
  { id: "pass", label: "点过轻退", category: "foley", variantsHint: "1 变体" },
  { id: "draw", label: "牌墙摸牌", category: "foley", variantsHint: "3 变体" },
  { id: "discard_light", label: "摸打轻放", category: "foley", variantsHint: "3 变体" },
  { id: "discard_heavy", label: "手打重拍", category: "foley", variantsHint: "3 变体" },
  { id: "meld_pon", label: "碰拍桌+尾音", category: "hybrid", variantsHint: "2 变体" },
  { id: "meld_kong", label: "杠拍桌+尾音", category: "hybrid", variantsHint: "1 变体" },
  { id: "added_kong_suspense", label: "补杠悬念", category: "foley", variantsHint: "1 变体" },
  { id: "win_tier_1", label: "胡牌一档 (0-1番)", category: "stinger", variantsHint: "1 变体" },
  { id: "win_tier_2", label: "胡牌二档 (2-3番)", category: "stinger", variantsHint: "1 变体" },
  { id: "win_tier_3", label: "胡牌三档 (4番/抢杠胡/多响)", category: "stinger", variantsHint: "1 变体" },
  { id: "draw_game", label: "荒庄收束", category: "stinger", variantsHint: "1 变体" },
  { id: "confirm", label: "开局确认", category: "stinger", variantsHint: "1 变体" },
];

export function buildAppIconPrompt() {
  return `${ART_DIRECTION_BASE}. Square app icon design featuring a single large centered 3D thick carved warm-ivory jade mahjong tile displaying a bold glossy cinnabar-red '中' character, mounted over a deep emerald-teal jade emblem backdrop with subtle burnished antique gold bevel frame and warm top-left specular gleam. Generous safe margin around edges for macOS squircle and iOS rounded icon masks, ultra-legible silhouette at 16px to 1024px, zero tiny text, zero corner badges.`;
}

export function buildTableFeltPrompt() {
  return `${ART_DIRECTION_BASE}. Top-down orthographic 16:9 luxury mahjong table felt surface, seamless fine-woven deep teal-jade velvet cloth (#0F3D39 to #144A45) illuminated by a soft warm-amber overhead parlor lamp glow in the center and gentle dark emerald vignette toward the outer rim, ultra-subtle embossed burnished-gold traditional geometric filigree tucked delicately into the four far corners. Strictly uncluttered calm low-contrast matte stage so carved ivory mahjong tiles pop effortlessly, zero mahjong tiles on the table, zero props, zero text, zero visible seam lines.`;
}

export function buildLobbyBgPrompt() {
  return `${ART_DIRECTION_BASE}. Wide 16:9 softly out-of-focus atmospheric interior of an upscale neo-Chinese evening mahjong lounge parlor, warm glowing amber paper lanterns, dark walnut screen lattice, subtle teal velvet curtains, hints of porcelain tea service in soft bokeh background, calm low-frequency dark composition crafted specifically to sit behind frosted-glass UI cards with crisp high contrast, zero text, zero people in foreground.`;
}

export function buildPersonaAnchorPrompt(persona) {
  return `${ART_DIRECTION_BASE}. Head-and-shoulders character portrait bust of ${persona.name}, ${persona.archetype}. Rich painterly comic impasto shading, expressive clean linework, signature ${persona.accentHex} rim-light accent against a clean dark ${persona.bgHex} painterly gradient backdrop, facing three-quarter front toward viewer with neutral relaxed confident baseline expression, centered composition with generous headroom suitable for 512x512 square avatar and diagonal impact portrait crop, zero text, zero border frame.`;
}

export function buildPersonaMoodPrompt(persona, mood) {
  return `Keep the exact same character identity, facial structure, hairstyle, clothing, art style, lighting palette, and framing as the reference portrait of ${persona.name} (${persona.archetype}). Change ONLY the facial expression, gaze, and subtle comic mood aura to show '${mood.label}' (${mood.id}): ${mood.expressionPrompt}. Maintain consistent modern urban Chinese comic impasto painting style with ${persona.accentHex} rim highlight over dark ${persona.bgHex} backdrop, centered bust composition, zero text, zero UI frame.`;
}
