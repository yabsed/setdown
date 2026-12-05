/**
 * ISO 639 language codes as mpv lists them (`langmap` in vendor/mpv/misc/language.c): the
 * two-letter code, its 639-2/B code, then any other three-letter spelling mpv accepts for it
 * (the 639-2/T code, and for Malay two more). The whole list, not a selection: it is one screen
 * of text, and a selection would have to guess which languages people's files are in.
 */
const ISO_639 = 'aa aar|ab abk|ae ave|af afr|ak aka|am amh|an arg|ar ara|as asm|av ava|ay aym|az aze|ba bak|be bel|bg bul|bh bih|bi bis|'
  + 'bm bam|bn ben|bo tib bod|br bre|bs bos|ca cat|ce che|ch cha|co cos|cr cre|cs cze ces|cu chu|cv chv|cy wel cym|da dan|'
  + 'de ger deu|dv div|dz dzo|ee ewe|el gre ell|en eng|eo epo|es spa|et est|eu baq eus|fa per fas|ff ful|fi fin|fj fij|'
  + 'fo fao|fr fre fra|fy fry|ga gle|gd gla|gl glg|gn grn|gu guj|gv glv|ha hau|he heb|hi hin|ho hmo|hr hrv|ht hat|hu hun|'
  + 'hy arm hye|hz her|ia ina|id ind|ie ile|ig ibo|ii iii|ik ipk|io ido|is ice isl|it ita|iu iku|ja jpn|jv jav|ka geo kat|'
  + 'kg kon|ki kik|kj kua|kk kaz|kl kal|km khm|kn kan|ko kor|kr kau|ks kas|ku kur|kv kom|kw cor|ky kir|la lat|lb ltz|lg lug|'
  + 'li lim|ln lin|lo lao|lt lit|lu lub|lv lav|mg mlg|mh mah|mi mao mri|mk mac mkd|ml mal|mn mon|mr mar|ms may msa zlm zsm|'
  + 'mt mlt|my bur mya|na nau|nb nob|nd nde|ne nep|ng ndo|nl dut nld|nn nno|no nor|nr nbl|nv nav|ny nya|oc oci|oj oji|'
  + 'om orm|or ori|os oss|pa pan|pi pli|pl pol|ps pus|pt por|qu que|rm roh|rn run|ro rum ron|ru rus|rw kin|sa san|sc srd|'
  + 'sd snd|se sme|sg sag|si sin|sk slo slk|sl slv|sm smo|sn sna|so som|sq alb sqi|sr srp|ss ssw|st sot|su sun|sv swe|'
  + 'sw swa|ta tam|te tel|tg tgk|th tha|ti tir|tk tuk|tl tgl|tn tsn|to ton|tr tur|ts tso|tt tat|tw twi|ty tah|ug uig|uk ukr|'
  + 'ur urd|uz uzb|ve ven|vi vie|vo vol|wa wln|wo wol|xh xho|yi yid|yo yor|za zha|zh chi zho|zu zul';

/**
 * Country codes that subtitle files carry where a language code belongs. `kr` is formally Kanuri,
 * but 8 of the 24 real SMI files this folder's parser was checked against declare Korean as
 * `lang:kr-KR`, and nobody's Kanuri subtitles are at stake. `jp` and `cn` are the same slip for
 * Japanese and Chinese; neither is an ISO 639-1 code, so nothing is lost by reading them so.
 */
const COUNTRY_FOR_LANGUAGE = 'kr ko|jp ja|cn zh';

const LANGUAGES = new Map<string, string>();
for (const row of ISO_639.split('|')) for (const code of row.split(' ')) LANGUAGES.set(code, row.slice(0, 2));
for (const row of COUNTRY_FOR_LANGUAGE.split('|')) LANGUAGES.set(row.slice(0, 2), row.slice(3));

/**
 * The two-letter language of a tag as files write it: `ko-KR`, `ko_KR`, `kor` and `KO` are all
 * `ko`. An empty tag, `und` and anything that is not a language code give ''.
 */
export function primaryLanguage(tag: string): string {
  return LANGUAGES.get(tag.trim().toLowerCase().split(/[-_]/, 1)[0]) ?? '';
}
