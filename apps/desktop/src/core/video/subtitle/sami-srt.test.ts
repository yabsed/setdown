import { describe, expect, it } from 'vitest';
import { cueLines } from './cue-markup';
import { parseSami, type SubtitleCue } from './sami';
import { cuesToSrt } from './sami-srt';
import { parseSrt } from './srt';

const one = (text: string) => cuesToSrt([{ start: 1000, end: 2000, text }]).split('\n').slice(2, -1).join('\n');

/**
 * What mpv shows for one cue's SRT text, to check that words survive it. The first step is
 * FFmpeg's `ff_htmlmarkup_to_ass` (vendor/ffmpeg/libavcodec/htmlsubtitles.c) with its tag
 * scanner ported branch for branch and its formatting output left out. The second is libass as
 * FFmpeg's own `ff_ass_bprint_text_event` counts on it: `\{` `\}` are braces, a `{…}` block is
 * not shown, `\N` breaks the line, `\h` is a hard space, and a word joiner is not drawn.
 */
function shownByMpv(srt: string): string {
  let ass = '', lineStart = true;
  for (let at = 0; at < srt.length; at++) {
    const character = srt[at];
    if (character === '\n') {
      if (lineStart) break;
      ass = `${ass.replace(/ +$/, '')}\\N`;
      lineStart = true;
      continue;
    }
    if (character === ' ') { if (!lineStart) ass += ' '; continue; }
    lineStart = false;
    if (character === '{') {
      const next = srt[at + 1] ?? '', close = srt.indexOf('}', at + 2);
      if ((next === '\\' || ('CcFfoPSsYy'.includes(next) && next && srt[at + 2] === ':')) && close >= 0) at = close;
      else ass += '{';
    } else if (character === '<') {
      let likely = true;
      for (; srt[at + 1] === '<'; at++) { ass += '<'; likely = false; }
      const closing = srt[at + 1] === '/' ? 1 : 0;
      if (closing) likely = true;
      const rest = /^([^<>]{0,127})>/.exec(srt.slice(at + closing + 1));   // scantag
      if (!rest) { ass += '<'; continue; }
      let name = rest[1];
      if (name.startsWith(' ')) { likely = false; name = name.replace(/^ +/, ''); }
      name = name.split(' ')[0];
      if (!/^[0-9a-zA-Z_/]*$/.test(name)) likely = false;
      const skip = rest[0].length + closing;
      if (/^font$/i.test(name) || /^[bisu]$/i.test(name)) at += skip;
      else if (/^br\/?$/i.test(name)) { ass += '\\N'; at += skip; }
      else if (likely) at += skip;
      else ass += '<';
    } else ass += character;
  }
  return ass.replace(/(\\N)+$/, '').replace(/ +$/, '')
    .replace(/\\([{}])|\{[^}]*\}|\\N|\\h|\u2060/g, (found, brace?: string) => brace ?? (found === '\\N' ? '\n' : found === '\\h' ? '\u00a0' : ''));
}
const words = (markup: string) => cueLines(markup).map(line => line.map(span => span.text).join('')).join('\n');

describe('SRT text for mpv', () => {
  it('numbers the cues and writes times as hours, minutes, seconds and milliseconds', () => {
    expect(cuesToSrt([{ start: 1000, end: 4200, text: '안녕하세요' }, { start: 3_723_004, end: 3_725_000, text: '첫 줄\n둘째 줄' }]))
      .toBe('1\n00:00:01,000 --> 00:00:04,200\n안녕하세요\n\n2\n01:02:03,004 --> 01:02:05,000\n첫 줄\n둘째 줄\n');
    expect(cuesToSrt([])).toBe('');
  });

  it('writes the styles as the tags SRT has for them', () => {
    expect(one('<b>굵게</b> <i>기울임</i> <u>밑줄</u> <font color="#ffff00">노랑</font>')).toBe('<b>굵게</b> <i>기울임</i> <u>밑줄</u> <font color="#ffff00">노랑</font>');
    expect(one('<b><font color="#ff0000">빨강</font></b>\n<b><font color="#ff0000">둘째</font></b>')).toBe('<b><font color="#ff0000">빨강</font></b>\n<b><font color="#ff0000">둘째</font></b>');
  });

  it('writes &, > and a harmless < as they are, since FFmpeg decodes no entities', () => {
    expect(one('Tom &amp; Jerry')).toBe('Tom & Jerry');
    expect(one('5 &gt; 3')).toBe('5 > 3');
    expect(one('I &lt;3 you')).toBe('I <3 you');
    expect(one('a &lt; b')).toBe('a < b');
    expect(one('&amp;lt;')).toBe('&lt;');
    expect(one('I &lt;3 <b>you</b>')).toBe('I <3 <b>you</b>');
  });

  it('guards a < that FFmpeg would take for the start of a tag', () => {
    // Without the guard FFmpeg drops " b " as a tag here, and everything from "3" to ">" in the second.
    expect(one('a &lt; b &gt; c')).toBe('a <<font></font> b > c');
    expect(one('&lt;3 그리고 화살표 -&gt;')).toBe('<<font></font>3 그리고 화살표 ->');
    expect(one('&lt;&lt;속보&gt;&gt;')).toBe('<<<font></font>속보>>');
    expect(one('메일 &lt;name@example.com&gt;')).toBe('메일 <<font></font>name@example.com>');
    expect(one('a &lt; b\nc &gt; d')).toBe('a <<font></font> b\nc > d');
  });

  it('writes braces and ASS escapes so that libass shows them as text', () => {
    expect(one('{웃음}')).toBe('\\{{}웃음}');
    expect(one('{\\an8}위')).toBe('\\{{}\\an8}위');
    expect(one('줄\\N바꿈 \\h \\n')).toBe('줄\\\u2060N바꿈 \\\u2060h \\\u2060n');
    expect(one('C:\\Users\\me')).toBe('C:\\Users\\me');
  });

  it('is shown by FFmpeg and libass as exactly the words of the cue', () => {
    for (const text of ['I &lt;3 you', 'a &lt; b &gt; c', '&lt;3 … -&gt;', '&lt;&lt;속보&gt;&gt;', '&lt;b&gt; 는 굵게', '&lt;/i&gt;', '&lt;br&gt;', '&lt;font color=red&gt;', 'x &lt; y\nz &gt; w',
      '<b>a &lt; b</b> &gt; c', '<i>&lt;</i>3&gt;', '{웃음}', '{\\an8}위', '}{', '\\N \\h \\{ \\}', '{c:$0000ff}', 'Tom &amp; Jerry &amp;amp;', '<font color="#ff0000">빨강 &lt;</font> 보통 &gt;',
      '메일 &lt;name@example.com&gt;', '&lt; b &gt;', '1984', '첫 줄\n\u3000\n셋째 줄']) {
      const srt = one(text);
      expect(shownByMpv(srt), srt).toBe(words(text));
    }
  });

  it('would lose words without the guards, which is what the check above is for', () => {
    expect(shownByMpv('a < b > c')).toBe('a  c');
    expect(shownByMpv('<3 … ->')).toBe('');
    expect(shownByMpv('{웃음}')).toBe('');
  });

  it('leaves out cues SRT cannot write, and keeps the numbering unbroken', () => {
    const cues: SubtitleCue[] = [{ start: 0, end: 1000, text: '하나' }, { start: 1000, end: 1000, text: '길이 없음' }, { start: 3000, end: 2000, text: '거꾸로' },
      { start: 4000, end: 5000, text: '' }, { start: Number.NaN, end: 5000, text: '시각 없음' }, { start: 5000, end: Infinity, text: '끝 없음' }, { start: 6000, end: 7000, text: '둘' }];
    expect(cuesToSrt(cues)).toBe('1\n00:00:00,000 --> 00:00:01,000\n하나\n\n2\n00:00:06,000 --> 00:00:07,000\n둘\n');
  });

  it('rounds to milliseconds, starts no earlier than zero and counts hours past 99', () => {
    expect(cuesToSrt([{ start: -250, end: 999.6, text: 'a' }, { start: 360_000_000, end: 360_000_001, text: 'b' }]))
      .toBe('1\n00:00:00,000 --> 00:00:01,000\na\n\n2\n100:00:00,000 --> 100:00:00,001\nb\n');
  });

  it('never writes a blank line inside a cue', () => {
    expect(one('하나\n\n둘\n ')).toBe('하나\n둘');
  });
});

describe('SAMI to SRT and back', () => {
  it('gives the same cues after a round trip through SRT text', () => {
    const [track] = parseSami(['<SAMI><BODY>',
      '<SYNC Start=1000><P Class=KRCC><b>굵게</b> <i>기울임</i><br><u>밑줄</u> <font color=yellow>노랑</font>',
      '<SYNC Start=2000><P Class=KRCC>I &lt;3 you &amp; a < b > c',
      '<SYNC Start=3000><P Class=KRCC><font color="#ff0000">빨강<br>둘째 <b>줄',
      '<SYNC Start=4000><P Class=KRCC>{웃음} \\N C:\\dir <<속보>>',
      '<SYNC Start=5000><P Class=KRCC>1984',
      '<SYNC Start=6000><P Class=KRCC>&nbsp;',
      '</BODY></SAMI>'].join('\n'));
    expect(track.cues).toHaveLength(5);
    expect(parseSrt(cuesToSrt(track.cues))).toEqual(track.cues);
  });
});
