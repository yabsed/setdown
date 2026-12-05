import { describe, expect, it } from 'vitest';
import { activeCues, cueLines, cueMarkup, cssColor, writeCueLines, type CueSpan } from './cue-markup';
import type { SubtitleCue } from './sami';

const plain = { bold: false, italic: false, underline: false, color: null };
const span = (text: string, style: Partial<CueSpan> = {}): CueSpan => ({ text, ...plain, ...style });

describe('colour values', () => {
  it('reads the three notations real files use as #rrggbb', () => {
    expect(cssColor('#FFFF00')).toBe('#ffff00');
    expect(cssColor('ffff00')).toBe('#ffff00');
    expect(cssColor('yellow')).toBe('#ffff00');
    expect(cssColor(' Yellow ')).toBe('#ffff00');
  });

  it('knows the colour names beyond the basic sixteen', () => {
    // These five are in the real SMI files.
    expect(['Gold', 'Skyblue', 'lightblue', 'violet', 'Lime'].map(cssColor)).toEqual(['#ffd700', '#87ceeb', '#add8e6', '#ee82ee', '#00ff00']);
    expect([cssColor('lightgrey'), cssColor('LightGray'), cssColor('darkslategrey')]).toEqual(['#d3d3d3', '#d3d3d3', '#2f4f4f']);
  });

  it('reads short and transparent hex forms and refuses the rest', () => {
    expect(cssColor('#fc0')).toBe('#ffcc00');
    expect(cssColor('ff000080')).toBe('#ff0000');
    expect(cssColor('##00ff00')).toBe('#00ff00');
    expect([cssColor(''), cssColor('#'), cssColor('12345'), cssColor('nonsense'), cssColor('rgb(1,2,3)'), cssColor('constructor')]).toEqual([null, null, null, null, null, null]);
  });
});

describe('cue markup from subtitle text', () => {
  it('keeps bold, italic and underline, whatever their case', () => {
    expect(cueMarkup('<B>굵게</B> <i>기울임</i> <U>밑줄</U>')).toBe('<b>굵게</b> <i>기울임</i> <u>밑줄</u>');
  });

  it('turns every spelling of <br> into a line break', () => {
    expect(cueMarkup('a<br>b<BR/>c<br />d')).toBe('a\nb\nc\nd');
  });

  it('reads a font colour written as #hex, bare hex or a name, with or without quotes and spaces', () => {
    expect(cueMarkup('<font color="#FFFF00">a</font> <font color=ff0000>b</font> <FONT COLOR=Gold>c</FONT>'))
      .toBe('<font color="#ffff00">a</font> <font color="#ff0000">b</font> <font color="#ffd700">c</font>');
    expect(cueMarkup('<font color = #ff9614>x</font>')).toBe('<font color="#ff9614">x</font>');
    expect(cueMarkup('<font face=굴림 color=\'red\' size=10>x</font>')).toBe('<font color="#ff0000">x</font>');
  });

  it('drops a font tag that names no colour and keeps its text', () => {
    expect(cueMarkup('<font face=HY목각파임B>글자</font> <font color=nonsense>둘</font>')).toBe('글자 둘');
  });

  it('lets an inner font colour win until it closes', () => {
    expect(cueMarkup('<font color=red>a<font color=blue>b</font>c</font>d'))
      .toBe('<font color="#ff0000">a</font><font color="#0000ff">b</font><font color="#ff0000">c</font>d');
    expect(cueMarkup('<font color=red>a<font face=x>b</font>c</font>d')).toBe('<font color="#ff0000">abc</font>d');
  });

  it('closes what the file left open, on every line', () => {
    expect(cueMarkup('<font color=red><b>a<br>b')).toBe('<b><font color="#ff0000">a</font></b>\n<b><font color="#ff0000">b</font></b>');
    expect(cueMarkup('<i>기울임')).toBe('<i>기울임</i>');
  });

  it('ignores a closing tag with nothing to close', () => {
    expect(cueMarkup('a</b></font></i>b')).toBe('ab');
  });

  it('keeps the meaning of badly nested and doubled tags while writing them well nested', () => {
    expect(cueMarkup('<b>a<i>b</b>c</i>d')).toBe('<b>a<i>b</i></b><i>c</i>d');
    expect(cueMarkup('<b>a<b>b</b>c</b>d')).toBe('<b>abc</b>d');
  });

  it('drops tags it does not know and keeps their text', () => {
    expect(cueMarkup('<span class=x>a</span><s>b</s><center>c</center><P>d</P>')).toBe('abcd');
    expect(cueMarkup('<c.yellow.bg_blue>a</c> <v Bob>b</v> <lang en>c</lang> <b.loud>d</b>')).toBe('a b c <b>d</b>');
  });

  it('decodes entities once and writes the three markup characters back escaped', () => {
    expect(cueMarkup('Tom &amp; Jerry &lt;3 &gt; &quot;x&quot; &apos;y&apos;')).toBe('Tom &amp; Jerry &lt;3 &gt; "x" \'y\'');
    expect(cueMarkup('&#44032;&#xAC01;&#x1F600;')).toBe('가각😀');
    expect(cueMarkup('&amp;lt;')).toBe('&amp;lt;');
    expect(cueMarkup('a&nbsp;b&NBSP;c')).toBe('a\u00a0b\u00a0c');
    expect(cueMarkup('a&nbsp b')).toBe('a\u00a0 b');
  });

  it('leaves an unknown or broken reference as the text it is', () => {
    expect(cueMarkup('R&D &bogus; &#xD800; &#99999999; &#; &')).toBe('R&amp;D &amp;bogus; &amp;#xD800; &amp;#99999999; &amp;#; &amp;');
  });

  it('takes a < that opens no tag for text', () => {
    expect(cueMarkup('I <3 you')).toBe('I &lt;3 you');
    expect(cueMarkup('a < b > c')).toBe('a &lt; b &gt; c');
    expect(cueMarkup('<<속보>>')).toBe('&lt;&lt;속보&gt;&gt;');
    expect(cueMarkup('메일 <name@example.com>')).toBe('메일 &lt;name@example.com&gt;');
    expect(cueMarkup('끝나지 않는 <b 태그')).toBe('끝나지 않는 &lt;b 태그');
    expect(cueMarkup('<＼ <＼ -좋은하루 되세요-')).toBe('&lt;＼ &lt;＼ -좋은하루 되세요-');
  });

  it('collapses white space as HTML does and trims every line', () => {
    expect(cueMarkup('  a \n\t b  ')).toBe('a b');
    expect(cueMarkup('a  <br>  b')).toBe('a\nb');
    expect(cueMarkup('<b>a</b>   <i>b</i>')).toBe('<b>a</b> <i>b</i>');
    expect(cueMarkup('<b> a </b>')).toBe('<b>a</b>');
  });

  it('drops lines with nothing on them', () => {
    expect(cueMarkup('a<br><br>b')).toBe('a\nb');
    expect(cueMarkup('&nbsp;<br>a<br>&nbsp;')).toBe('a');
    expect(cueMarkup('&nbsp;a&nbsp;')).toBe('a');
  });

  it('gives nothing for text that shows nothing', () => {
    for (const empty of ['', '&nbsp;', '&nbsp', ' \n ', '<br>', '<font color=red>&nbsp;</font>', '<b></b>', '&nbsp;<br>&nbsp;', '\u3000', '\u3000<br>\u00a0']) expect(cueMarkup(empty)).toBe('');
  });

  it('keeps a line of wide spaces between lines of text', () => {
    expect(cueMarkup('a<br>\u3000\u3000<br>b')).toBe('a\n\u3000\u3000\nb');
  });

  it('writes ruby text in brackets after its base', () => {
    expect(cueMarkup('<ruby>君<rt>きみ</rt></ruby>の<ruby>指<rt>ゆび</rt></ruby>')).toBe('君(きみ)の指(ゆび)');
    expect(cueMarkup('<ruby>漢<rp>(</rp><rt>かん</rt><rp>)</rp></ruby>字')).toBe('漢(かん)字');
    expect(cueMarkup('<font color=red><ruby>君<rt> きみ </rt></ruby></font>')).toBe('<font color="#ff0000">君(きみ)</font>');
  });

  it('does not bracket ruby text twice', () => {
    // The one real file with ruby writes <rt>(きみ)</rt>.
    expect(cueMarkup('<ruby>君<rt>(きみ)</rt></ruby>')).toBe('君(きみ)');
    expect(cueMarkup('<ruby>君<rt>（きみ）</rt></ruby>')).toBe('君（きみ）');
  });

  it('ends ruby text the file never closes, and reads <rt> outside ruby as nothing', () => {
    expect(cueMarkup('<ruby>君<rt>きみ')).toBe('君(きみ)');
    expect(cueMarkup('<ruby>君<rt>きみ</ruby>は')).toBe('君(きみ)は');
    expect(cueMarkup('a<rt>b</rt>c')).toBe('abc');
  });

  it('removes control characters and a stray byte order mark', () => {
    expect(cueMarkup('a\0b\u0007c\ufeffd&#0;e')).toBe('abcde');
  });

  it('reads a line feed as white space, or as a line break when asked', () => {
    expect(cueMarkup('<i>a\nb</i>')).toBe('<i>a b</i>');
    expect(cueMarkup('<i>a\nb</i>', 'break')).toBe('<i>a</i>\n<i>b</i>');
    expect(cueMarkup('a \n\n b\n', 'break')).toBe('a\nb');
  });
});

describe('cue lines', () => {
  it('gives each line as runs of one style', () => {
    expect(cueLines('<b>a <i>b</i></b>\n<font color="#ff0000">c</font> d')).toEqual([
      [span('a ', { bold: true }), span('b', { bold: true, italic: true })],
      [span('c', { color: '#ff0000' }), span(' d')],
    ]);
    expect(cueLines('<u>밑줄</u>')).toEqual([[span('밑줄', { underline: true })]]);
  });

  it('gives the three escaped characters back as text', () => {
    expect(cueLines('I &lt;3 you &amp; a &gt; b')).toEqual([[span('I <3 you & a > b')]]);
    expect(cueLines('&amp;lt;')).toEqual([[span('&lt;')]]);
  });

  it('has no lines for an empty cue', () => {
    expect(cueLines('')).toEqual([]);
  });

  it('shows what is not cue markup as the characters it is', () => {
    expect(cueLines('a < b & c <x> <font color="red">d</font>')).toEqual([[span('a < b & c <x> <font color="red">d')]]);
    expect(cueLines('</b>a</font>')).toEqual([[span('a')]]);
  });

  it('reads back exactly what cueMarkup writes', () => {
    const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    for (const source of ['<b>a<i>b</b>c</i>d', '<font color=red>a<br><u>b</u> &lt;3</font>', 'x &amp; y<br><i>z', '<ruby>君<rt>きみ</rt></ruby>']) {
      const markup = cueMarkup(source);
      expect(writeCueLines(cueLines(markup), escape)).toBe(markup);
    }
  });
});

describe('cues on screen at a time', () => {
  const cue = (start: number, end: number, text = `${start}`): SubtitleCue => ({ start, end, text });

  it('includes the start and excludes the end', () => {
    const cues = [cue(1000, 2000), cue(2000, 3000), cue(5000, 6000)];
    expect(activeCues(cues, 999)).toEqual([]);
    expect(activeCues(cues, 1000)).toEqual([cues[0]]);
    expect(activeCues(cues, 1999)).toEqual([cues[0]]);
    expect(activeCues(cues, 2000)).toEqual([cues[1]]);
    expect(activeCues(cues, 3000)).toEqual([]);
    expect(activeCues(cues, 5500)).toEqual([cues[2]]);
    expect(activeCues(cues, 6000)).toEqual([]);
    expect(activeCues([], 0)).toEqual([]);
  });

  it('finds every overlapping cue, in list order', () => {
    // A sign that stays up while three lines of dialogue pass, as SRT files converted from ASS have.
    const cues = [cue(0, 500), cue(1000, 9000, 'sign'), cue(2000, 3000), cue(3000, 4000), cue(3500, 3800), cue(9000, 9500)];
    expect(activeCues(cues, 2500).map(found => found.text)).toEqual(['sign', '2000']);
    expect(activeCues(cues, 3600).map(found => found.text)).toEqual(['sign', '3000', '3500']);
    expect(activeCues(cues, 8000).map(found => found.text)).toEqual(['sign']);
    expect(activeCues(cues, 9000).map(found => found.text)).toEqual(['9000']);
  });

  it('agrees with a plain scan over a long list', () => {
    const cues = Array.from({ length: 5000 }, (_, index) => cue(index * 1000, index * 1000 + (index % 7 === 0 ? 20_000 : 800)));
    for (const time of [0, 799, 800, 123_456, 2_500_500, 4_999_000, 5_019_999, 5_020_000]) {
      expect(activeCues(cues, time)).toEqual(cues.filter(found => found.start <= time && time < found.end));
    }
  });

  it('notices a list that grew since it was last asked about', () => {
    const cues = [cue(0, 1000)];
    expect(activeCues(cues, 500)).toEqual([cues[0]]);
    cues.push(cue(1000, 5000));
    expect(activeCues(cues, 1500)).toEqual([cues[1]]);
  });
});
