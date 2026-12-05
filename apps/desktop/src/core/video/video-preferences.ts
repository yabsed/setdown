/**
 * The player's settings: Cine's Preferences (vendor/cine/src/preferences.blp, with the defaults of
 * data/io.github.diegopvlk.Cine.gschema.xml) without the rows that belong to its own windows, sessions and
 * configuration folder. One set for every video tab.
 */
export type PrimaryClick = 'play' | 'focus-play' | 'none';
export type SecondaryClick = 'play' | 'menu' | 'none';
export type VideoPreferences = {
  /** A small picture of the place the pointer is over on the seek bar. */
  thumbnails: boolean;
  normalize: boolean;
  /** Decode on the GPU where the driver is known to be sound. */
  hardware: boolean;
  /** `#rrggbb`. */
  subtitleColor: string;
  subtitleBackground: boolean;
  /** `#rrggbb`; drawn at Cine's opacity. */
  subtitleBackgroundColor: string;
  /** A font family; empty for the system's sans-serif. */
  subtitleFont: string;
  /** Language codes in order of preference, `ko,en`; empty for the application's language. */
  subtitleLanguages: string;
  /** As above; empty leaves the choice to the file. */
  audioLanguages: string;
  primaryClick: PrimaryClick;
  secondaryClick: SecondaryClick;
};

/**
 * Cine's defaults, but for the two clicks (its own are "nothing" and "play"): every other surface of Setdown
 * opens its menu with the secondary button, and a click on a video plays it in every player a person has met.
 * The preferred subtitle language is empty in both; here empty means the application's language.
 */
export const DEFAULT_VIDEO_PREFERENCES: VideoPreferences = {
  thumbnails: false, normalize: false, hardware: true, subtitleColor: '#ebebeb', subtitleBackground: false, subtitleBackgroundColor: '#000000',
  subtitleFont: '', subtitleLanguages: '', audioLanguages: '', primaryClick: 'play', secondaryClick: 'menu',
};
export const PRIMARY_CLICKS: readonly { value: PrimaryClick; label: string }[] = [
  { value: 'play', label: 'Play/Pause' }, { value: 'focus-play', label: 'Focus/Play/Pause' }, { value: 'none', label: 'Bypass' },
];
export const SECONDARY_CLICKS: readonly { value: SecondaryClick; label: string }[] = [
  { value: 'play', label: 'Play/Pause' }, { value: 'menu', label: 'Context Menu' }, { value: 'none', label: 'Bypass' },
];

const COLOUR = /^#[0-9a-f]{6}$/i;
const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const MAX_LANGUAGES = 8;

/** A typed list of language codes as it is kept: the codes that are codes, in lower case, without repeats. */
export function languageCodes(text: unknown): string[] {
  if (typeof text !== 'string') return [];
  const codes: string[] = [];
  for (const part of text.split(/[,;\s]+/)) {
    const code = part.toLowerCase();
    if (LANGUAGE.test(code) && !codes.includes(code) && codes.length < MAX_LANGUAGES) codes.push(code);
  }
  return codes;
}
/** A font family as fontconfig names one: printable, of a sane length. Anything else is the default. */
function fontFamily(value: unknown): string {
  if (typeof value !== 'string') return '';
  const name = value.trim();
  return name.length <= 120 && [...name].every(character => character >= ' ' && character !== '\u007f') ? name : '';
}

/** Settings from storage or from another process: each value that is not what it should be becomes the default. */
export function readVideoPreferences(value: unknown): VideoPreferences {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const flag = (name: 'thumbnails' | 'normalize' | 'hardware' | 'subtitleBackground') => typeof input[name] === 'boolean' ? input[name] as boolean : DEFAULT_VIDEO_PREFERENCES[name];
  const colour = (name: 'subtitleColor' | 'subtitleBackgroundColor') => typeof input[name] === 'string' && COLOUR.test(input[name] as string) ? (input[name] as string).toLowerCase() : DEFAULT_VIDEO_PREFERENCES[name];
  return {
    thumbnails: flag('thumbnails'), normalize: flag('normalize'), hardware: flag('hardware'),
    subtitleColor: colour('subtitleColor'), subtitleBackground: flag('subtitleBackground'), subtitleBackgroundColor: colour('subtitleBackgroundColor'),
    subtitleFont: fontFamily(input.subtitleFont),
    subtitleLanguages: languageCodes(input.subtitleLanguages).join(','), audioLanguages: languageCodes(input.audioLanguages).join(','),
    primaryClick: PRIMARY_CLICKS.some(click => click.value === input.primaryClick) ? input.primaryClick as PrimaryClick : DEFAULT_VIDEO_PREFERENCES.primaryClick,
    secondaryClick: SECONDARY_CLICKS.some(click => click.value === input.secondaryClick) ? input.secondaryClick as SecondaryClick : DEFAULT_VIDEO_PREFERENCES.secondaryClick,
  };
}

/** The subtitle languages wanted, most wanted first: the typed list, or the application's language. */
export function wantedSubtitleLanguages(preferences: Pick<VideoPreferences, 'subtitleLanguages'>, locale: string): string[] {
  const typed = languageCodes(preferences.subtitleLanguages);
  if (typed.length) return typed;
  const own = locale.toLowerCase().split('-')[0];
  return LANGUAGE.test(own) ? [own] : [];
}

/** Cine's name for its loudness filter is `@cine_loudnorm`; the filter is the same (preferences.py:66). */
export const NORMALIZE_FILTER = '@setdown-loudnorm:lavfi=[loudnorm=I=-20]';
export const NORMALIZE_LABEL = '@setdown-loudnorm';
/** Cine's opacity for the box behind subtitles and for the shadow of plain ones (`#97000000`), and its edge (`#B6000000`). */
const BACK_ALPHA = '97', EDGE = '#B6000000';

/**
 * The settings as mpv properties, by Cine's rules (preferences.py:33-49 and its change handlers). `copied`: pictures
 * are copied out of the engine, where the integrated GPU's decoder into memory comes first (mpv's own order would
 * wake a second, discrete GPU for it).
 */
export function engineProperties(preferences: VideoPreferences, locale: string, copied: boolean): [name: string, value: string][] {
  const box = preferences.subtitleBackground, back = `#${BACK_ALPHA}${preferences.subtitleBackgroundColor.slice(1)}`;
  return [
    ['sub-color', preferences.subtitleColor],
    ['sub-font', preferences.subtitleFont || 'sans-serif'],
    ['sub-border-style', box ? 'background-box' : 'outline-and-shadow'],
    ['sub-shadow-offset', box ? '8' : '0.6'],
    ['sub-back-color', box ? back : `#${BACK_ALPHA}000000`],
    // Cine gives the shadow the back colour when it starts (window.py:158); here a change made later does the same.
    ['sub-shadow-color', box ? back : `#${BACK_ALPHA}000000`],
    ['sub-border-color', box ? back : EDGE],
    ['slang', wantedSubtitleLanguages(preferences, locale).join(',')],
    ['alang', languageCodes(preferences.audioLanguages).join(',')],
    ['hwdec', !preferences.hardware ? 'no' : copied ? 'vaapi-copy,auto-copy-safe' : 'auto-safe'],
  ];
}
