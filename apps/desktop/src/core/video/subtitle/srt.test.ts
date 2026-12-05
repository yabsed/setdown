import { describe, expect, it } from 'vitest';
import { parseSrt } from './srt';

const cues = (text: string) => parseSrt(text).map(cue => [cue.start, cue.end, cue.text]);

describe('SRT', () => {
  it('reads numbered cues with their times and lines', () => {
    expect(cues('1\n00:00:01,000 --> 00:00:04,200\n안녕하세요\n\n2\n01:02:03,004 --> 01:02:05,000\n첫 줄\n둘째 줄\n'))
      .toEqual([[1000, 4200, '안녕하세요'], [3_723_004, 3_725_000, '첫 줄\n둘째 줄']]);
  });

  it('reads Windows line ends, a byte order mark and a file that ends without a line feed', () => {
    expect(cues('\ufeff1\r\n00:00:01,000 --> 00:00:02,000\r\n하나\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\n둘')).toEqual([[1000, 2000, '하나'], [3000, 4000, '둘']]);
    expect(cues('1\r00:00:01,000 --> 00:00:02,000\r하나\r')).toEqual([[1000, 2000, '하나']]);
  });

  it('keeps bold, italic, underline and font colour and drops other tags', () => {
    expect(cues('1\n00:00:01,000 --> 00:00:02,000\n<b>굵게</b> <i>기울임</i> <u>밑줄</u>\n<font color="#FFFF00">노랑</font> <font color=red size=20>빨강</font> <s>지움</s>\n'))
      .toEqual([[1000, 2000, '<b>굵게</b> <i>기울임</i> <u>밑줄</u>\n<font color="#ffff00">노랑</font> <font color="#ff0000">빨강</font> 지움']]);
  });

  it('closes an italic that runs over a line break on each line', () => {
    expect(cues('1\n00:00:01,000 --> 00:00:02,000\n<i>첫 줄\n둘째 줄</i>\n')).toEqual([[1000, 2000, '<i>첫 줄</i>\n<i>둘째 줄</i>']]);
  });

  it('drops ASS override blocks and reads the ASS line break and hard space', () => {
    expect(cues('1\n00:00:01,000 --> 00:00:02,000\n{\\an8}위에 {\\i1}기울임{\\i0}\\N둘째\\h줄\n')).toEqual([[1000, 2000, '위에 기울임\n둘째\u00a0줄']]);
    expect(cues('1\n00:00:01,000 --> 00:00:02,000\n{웃음} \\{중괄호\\} C:\\dir\n')).toEqual([[1000, 2000, '{웃음} {중괄호} C:\\dir']]);
  });

  it('keeps < and & that are text', () => {
    expect(cues('1\n00:00:01,000 --> 00:00:02,000\nI <3 you & a < b > c\n')).toEqual([[1000, 2000, 'I &lt;3 you &amp; a &lt; b &gt; c']]);
  });

  it('does not cut a cue at a blank line inside it', () => {
    expect(cues('1\n00:00:01,000 --> 00:00:02,000\n하나\n\n둘\n\n2\n00:00:03,000 --> 00:00:04,000\n셋\n')).toEqual([[1000, 2000, '하나\n둘'], [3000, 4000, '셋']]);
  });

  it('takes a number above a timing line for the counter, and any other number for text', () => {
    expect(cues('1\n00:00:01,000 --> 00:00:02,000\n몇 년이었지?\n1984\n\n2\n00:00:03,000 --> 00:00:04,000\n2 더하기 2\n\n3\n00:00:05,000 --> 00:00:06,000\n1984\n'))
      .toEqual([[1000, 2000, '몇 년이었지?\n1984'], [3000, 4000, '2 더하기 2'], [5000, 6000, '1984']]);
  });

  it('reads cues without counters', () => {
    expect(cues('00:00:01,000 --> 00:00:02,000\n하나\n\n00:00:03,000 --> 00:00:04,000\n둘\n')).toEqual([[1000, 2000, '하나'], [3000, 4000, '둘']]);
  });

  it('ignores coordinates after the times and what precedes the first cue', () => {
    expect(cues('자막 제작: 누군가\n\n1\n00:00:01,000 --> 00:00:02,000  X1:100 X2:200 Y1:300 Y2:400\n하나\n')).toEqual([[1000, 2000, '하나']]);
  });

  it('drops a cue that ends at or before its start, or has no text', () => {
    expect(cues('1\n00:00:05,000 --> 00:00:05,000\n길이 없음\n\n2\n00:00:09,000 --> 00:00:08,000\n거꾸로\n\n3\n00:00:10,000 --> 00:00:11,000\n\n4\n00:00:12,000 --> 00:00:13,000\n<i> </i>\n\n5\n00:00:14,000 --> 00:00:15,000\n남는 것\n'))
      .toEqual([[14000, 15000, '남는 것']]);
  });

  it('sorts cues by start and keeps the file order of cues at one time', () => {
    expect(cues('1\n00:00:05,000 --> 00:00:06,000\n셋\n\n2\n00:00:01,000 --> 00:00:09,000\n하나\n\n3\n00:00:01,000 --> 00:00:02,000\n둘\n'))
      .toEqual([[1000, 9000, '하나'], [1000, 2000, '둘'], [5000, 6000, '셋']]);
  });

  it('reads a fraction of any width as milliseconds, as FFmpeg does', () => {
    expect(cues('1\n0:0:1,5 --> 0:0:2,50\na\n')).toEqual([[1005, 2050, 'a']]);
  });
});

describe('WebVTT', () => {
  const vtt = ['WEBVTT - 제목', 'Kind: captions', '', 'STYLE', '::cue { color: yellow }', '', 'NOTE', '이 줄은 주석이다', '', 'intro',
    '00:01.000 --> 00:04.200 line:0 position:50% align:start', '<v Roger>안녕하세요</v> <c.yellow.bg_blue>노랑</c>', '', 'NOTE 한 줄 주석', '',
    '2', '01:02:03.004 --> 01:02:05.000', '<i>첫 줄</i>', 'Tom &amp; Jerry &lt;3 <00:00:04.000>노래&nbsp;가사', ''].join('\n');

  it('reads times with a full stop and no hours, and skips the header, NOTE, STYLE and cue names', () => {
    expect(cues(vtt)).toEqual([[1000, 4200, '안녕하세요 노랑'], [3_723_004, 3_725_000, '<i>첫 줄</i>\nTom &amp; Jerry &lt;3 노래\u00a0가사']]);
  });

  it('ends a cue at its first blank line', () => {
    expect(cues('WEBVTT\n\n00:01.000 --> 00:02.000\n하나\n\n주석 아닌 떠 있는 글자\n\n00:03.000 --> 00:04.000\n둘\n')).toEqual([[1000, 2000, '하나'], [3000, 4000, '둘']]);
  });
});

describe('text that is not a subtitle file', () => {
  it('gives no cues and never throws', () => {
    for (const text of ['', '\n\n', 'plain text', '00:00:01,000 -->', '--> 00:00:02,000', '1\n00:00:01,000 --> 00:00:02,000', '<SAMI><BODY><SYNC Start=1><P>x', 'WEBVTT', '\0\0\0', '99999999999999999999:00:00,000 --> 0:0:1,0\nx']) {
      expect(parseSrt(text)).toEqual([]);
    }
  });

  it('reads a megabyte of anything in about the time of a megabyte of subtitles', () => {
    const fill = (unit: string) => unit.repeat(Math.ceil((1 << 20) / unit.length));
    const started = performance.now();
    for (const input of [fill('00:00:01,000 --> 00:00:02,000\n'), fill('1'), fill('\n'), fill(' '), `1\n00:00:01,000 --> 00:00:02,000\n${fill('{\\')}`, `1\n00:00:01,000 --> 00:00:02,000\n${fill('< a ')}`,
      `1\n00:00:01,000 --> 00:00:02,000\n${fill('<font color=red>')}`]) parseSrt(input);
    expect(performance.now() - started).toBeLessThan(20_000);
  }, 30_000);
});
