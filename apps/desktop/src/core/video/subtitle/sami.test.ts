import { describe, expect, it } from 'vitest';
import { LAST_CUE_MS, parseSami, type SamiTrack } from './sami';

const STYLE = '.KRCC { Name:한국어; lang:ko-KR; SAMIType:CC; }\n.ENCC { Name:English; lang:en-US; SAMIType:CC; }';
/** A file laid out as the real ones are: the class table inside a comment inside STYLE, and nothing closed in the body. */
const sami = (body: string, style = STYLE) => `<SAMI>\n<HEAD>\n<TITLE>제목</TITLE>\n<STYLE TYPE="text/css">\n<!--\n`
  + `P { margin-left:2pt; margin-top:1.5pt; font-size:20pt; font-family:굴림, Arial; color:white; }\n${style}\n#STDPrn { Name:Standard Print; }\n-->\n</STYLE>\n</HEAD>\n<BODY>\n${body}\n</BODY>\n</SAMI>\n`;
const cues = (track: SamiTrack | undefined) => track?.cues.map(cue => [cue.start, cue.end, cue.text]);
const classes = (tracks: SamiTrack[]) => tracks.map(track => track.className);
const only = (body: string) => cues(parseSami(sami(body))[0]);

describe('rule 1: the class table in STYLE', () => {
  it('gives each track its class, display name and language', () => {
    const tracks = parseSami(sami('<SYNC Start=0><P Class=KRCC>가<P Class=ENCC>a'));
    expect(tracks.map(({ className, name, language }) => ({ className, name, language }))).toEqual([
      { className: 'KRCC', name: '한국어', language: 'ko' }, { className: 'ENCC', name: 'English', language: 'en' }]);
  });

  it('lists tracks in the order the file declares them, not the order they first speak', () => {
    expect(classes(parseSami(sami('<SYNC Start=0><P Class=ENCC>a\n<SYNC Start=10><P Class=KRCC>가')))).toEqual(['KRCC', 'ENCC']);
  });

  it('matches class names without case and writes them in capitals', () => {
    const [track] = parseSami(sami('<sync start=0><p class=krcc>가', '.krcc { name: Korean ; lang: ko-kr ; samitype: cc ; }'));
    expect(track).toMatchObject({ className: 'KRCC', name: 'Korean', language: 'ko' });
  });

  it('reads a quoted name and the `kr-KR` that real files write for Korean', () => {
    const [track] = parseSami(sami('<SYNC Start=0><P Class=KRCC>가', '.KRCC {Name:"한글"; lang:kr-KR; SAMIType:CC;}'));
    expect(track).toMatchObject({ name: '한글', language: 'ko' });
  });

  it('falls back on the class name when the declaration has no language', () => {
    const [track] = parseSami(sami('<SYNC Start=0><P Class=JPCC>あ', '.JPCC { Name:일본어; }'));
    expect(track).toMatchObject({ name: '일본어', language: 'ja' });
  });

  it('is not misled by other rules, numbers with a full stop or a broken declaration', () => {
    const style = 'P { margin-top:1.5pt; }\n.ENCC, { Name:ENCC,; lang:kr-KR; }\n.KRCC { Name:한국어; lang:ko-KR; }\n#Large { Name:Large; font-size:1.5em; }';
    const tracks = parseSami(sami('<SYNC Start=0><P Class=KRCC>가', style));
    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({ className: 'KRCC', name: '한국어', language: 'ko' });
  });

  it('reads a file with no STYLE block at all', () => {
    expect(parseSami('<SAMI><BODY><SYNC Start=100><P Class=KRCC>가<SYNC Start=200><P Class=KRCC>&nbsp;</BODY></SAMI>'))
      .toEqual([{ className: 'KRCC', name: '', language: 'ko', cues: [{ start: 100, end: 200, text: '가' }] }]);
  });
});

describe('rule 2: cutting at SYNC', () => {
  it('reads Start in any case, quoted or not, with spaces, and expects no closing tag', () => {
    const body = '<SYNC Start=100><P Class=KRCC>하나\n<sync start="200"><p class="KRCC">둘\n<Sync START = \'300\' ><P Class=KRCC>셋\n<SYNC Start=400ms><P Class=KRCC>&nbsp;';
    expect(only(body)).toEqual([[100, 200, '하나'], [200, 300, '둘'], [300, 400, '셋']]);
  });

  it('reads closing tags too, though no real file has them', () => {
    expect(only('<SYNC Start=100><P Class=KRCC>하나</P></SYNC>\n<SYNC Start=200><P Class=KRCC>&nbsp;</P></SYNC>')).toEqual([[100, 200, '하나']]);
  });

  it('ignores everything before the first SYNC', () => {
    const text = sami('<SYNC Start=100><P Class=KRCC>하나').replace('</HEAD>', '제작 : 누군가\n</HEAD>').replace('<BODY>', '<BODY>\n떠 있는 글자 <b>굵게</b>');
    expect(cues(parseSami(text)[0])).toEqual([[100, 100 + LAST_CUE_MS, '하나']]);
  });

  it('leaves out a SYNC whose time cannot be read, without gluing its text to the line before', () => {
    expect(only('<SYNC Start=100><P Class=KRCC>하나\n<SYNC><P Class=KRCC>시각 없음\n<SYNC Start=abc><P Class=KRCC>글자\n<SYNC Start=900><P Class=KRCC>&nbsp;'))
      .toEqual([[100, 900, '하나']]);
  });

  it('starts a negative time at zero and leaves out a number too long to be a time', () => {
    expect(only('<SYNC Start=-500><P Class=KRCC>하나\n<SYNC Start=300><P Class=KRCC>&nbsp;\n<SYNC Start=99999999999999999999><P Class=KRCC>둘')).toEqual([[0, 300, '하나']]);
  });
});

describe('rule 3: classes become tracks', () => {
  it('makes a track for a class the file never declares, guessing its language from the name', () => {
    const tracks = parseSami(sami('<SYNC Start=0><P Class=KRCC>가<P Class=EGCC>a<P Class=CNCC>中<P Class=ENUSCC>b<P Class=FRCC>c<P Class=CHCC>文<P Class=SUBTITLE>d<P Class=UNKNOWNCC>e', '.KRCC { Name:한국어; lang:ko-KR; }'));
    expect(tracks.map(track => [track.className, track.name, track.language])).toEqual([['KRCC', '한국어', 'ko'], ['EGCC', '', 'en'], ['CNCC', '', 'zh'],
      ['ENUSCC', '', 'en'], ['FRCC', '', 'fr'], ['CHCC', '', 'zh'], ['SUBTITLE', '', ''], ['UNKNOWNCC', '', '']]);
  });

  it('reads a file that names no class as one track', () => {
    const tracks = parseSami('<SAMI><BODY>\n<SYNC Start=1000><P>하나\n<SYNC Start=2000>둘\n<SYNC Start=3000><P>&nbsp;\n</BODY></SAMI>');
    expect(tracks).toEqual([{ className: '', name: '', language: '', cues: [{ start: 1000, end: 2000, text: '하나' }, { start: 2000, end: 3000, text: '둘' }] }]);
  });

  it('gives that one track the declared class when the file declares exactly one', () => {
    const [track] = parseSami(sami('<SYNC Start=1000><P>하나', '.KRCC { Name:한국어; lang:ko-KR; }'));
    expect(track).toMatchObject({ className: 'KRCC', name: '한국어', language: 'ko' });
    expect(parseSami(sami('<SYNC Start=1000><P>하나'))[0]).toMatchObject({ className: '', name: '', language: '' });
  });

  it('shows a paragraph without a class in every language', () => {
    const tracks = parseSami(sami('<SYNC Start=0><P Class=KRCC>가<P Class=ENCC>a\n<SYNC Start=100><P>♪\n<SYNC Start=200><P Class=KRCC>나\n<SYNC Start=300><P Class=ENCC>b'));
    expect(cues(tracks[0])).toEqual([[0, 100, '가'], [100, 200, '♪'], [200, 200 + LAST_CUE_MS, '나']]);
    expect(cues(tracks[1])).toEqual([[0, 100, 'a'], [100, 300, '♪'], [300, 300 + LAST_CUE_MS, 'b']]);
  });

  it('leaves out a class that never says anything', () => {
    expect(classes(parseSami(sami('<SYNC Start=0><P Class=KRCC>가<P Class=ENCC>&nbsp;\n<SYNC Start=100><P Class=ENCC>')))).toEqual(['KRCC']);
  });
});

describe('rule 4: a line ends at the next SYNC of its own class', () => {
  it('keeps interleaved languages apart', () => {
    const tracks = parseSami(sami([
      '<SYNC Start=1000><P Class=KRCC>가',
      '<SYNC Start=1500><P Class=ENCC>a',
      '<SYNC Start=2000><P Class=ENCC>b',
      '<SYNC Start=4000><P Class=KRCC>나',
      '<SYNC Start=4500><P Class=ENCC>&nbsp;',
      '<SYNC Start=6000><P Class=KRCC>&nbsp;',
    ].join('\n')));
    expect(cues(tracks[0])).toEqual([[1000, 4000, '가'], [4000, 6000, '나']]);
    expect(cues(tracks[1])).toEqual([[1500, 2000, 'a'], [2000, 4500, 'b']]);
  });

  it('reads one language written after the other, where FFmpeg makes lines of no length', () => {
    // The shape of the real `ouatic3.smi`: all of KRCC, then all of ENCC starting again from the beginning.
    const tracks = parseSami(sami([
      '<SYNC Start=1000><P Class=KRCC>가', '<SYNC Start=3000><P Class=KRCC>&nbsp;', '<SYNC Start=5000><P Class=KRCC>나', '<SYNC Start=7000><P Class=KRCC>&nbsp;',
      '<SYNC Start=1200><P Class=ENCC>a', '<SYNC Start=3100><P Class=ENCC>&nbsp;', '<SYNC Start=5000><P Class=ENCC>b', '<SYNC Start=7100><P Class=ENCC>&nbsp;',
    ].join('\n')));
    expect(cues(tracks[0])).toEqual([[1000, 3000, '가'], [5000, 7000, '나']]);
    expect(cues(tracks[1])).toEqual([[1200, 3100, 'a'], [5000, 7100, 'b']]);
  });

  it('reads several languages inside one SYNC', () => {
    const tracks = parseSami(sami('<SYNC Start=0><P Class=KRCC>안녕하세요<br>테스트입니다.\n<P Class=ENCC>Hello<br>This is a test.\n<SYNC Start=1800><P Class=KRCC>&nbsp;\n<P Class=ENCC>&nbsp;'));
    expect(cues(tracks[0])).toEqual([[0, 1800, '안녕하세요\n테스트입니다.']]);
    expect(cues(tracks[1])).toEqual([[0, 1800, 'Hello\nThis is a test.']]);
  });

  it('joins paragraphs of one class inside one SYNC as lines', () => {
    expect(only('<SYNC Start=0><P Class=KRCC>화자<P Class=KRCC>대사<P Class=KRCC>&nbsp;\n<SYNC Start=900><P Class=KRCC>&nbsp;')).toEqual([[0, 900, '화자\n대사']]);
  });
});

describe('rule 5: a paragraph of nothing clears the screen', () => {
  it('ends the line before it and makes no cue, however the nothing is written', () => {
    for (const clear of ['&nbsp;', '', '  \n ', '&nbsp', '<br>', '&nbsp;<br>&nbsp;', '<font color=white>&nbsp;</font>', '\u3000']) {
      expect(only(`<SYNC Start=100><P Class=KRCC>하나\n<SYNC Start=250><P Class=KRCC>${clear}\n<SYNC Start=900><P Class=KRCC>둘\n<SYNC Start=950><P Class=KRCC>&nbsp;`))
        .toEqual([[100, 250, '하나'], [900, 950, '둘']]);
    }
  });

  it('clears every language when the SYNC has no paragraph at all', () => {
    const tracks = parseSami(sami('<SYNC Start=0><P Class=KRCC>가<P Class=ENCC>a\n<SYNC Start=500>&nbsp;\n<SYNC Start=800><P Class=ENCC>b\n<SYNC Start=900>'));
    expect(cues(tracks[0])).toEqual([[0, 500, '가']]);
    expect(cues(tracks[1])).toEqual([[0, 500, 'a'], [800, 900, 'b']]);
  });

  it('does not let one language clear another', () => {
    const tracks = parseSami(sami('<SYNC Start=0><P Class=KRCC>가\n<SYNC Start=100><P Class=ENCC>&nbsp;\n<SYNC Start=400><P Class=KRCC>&nbsp;'));
    expect(cues(tracks[0])).toEqual([[0, 400, '가']]);
  });
});

describe('rule 6: SYNCs out of time order', () => {
  it('sorts each class by time', () => {
    expect(only('<SYNC Start=5000><P Class=KRCC>셋\n<SYNC Start=5500><P Class=KRCC>&nbsp;\n<SYNC Start=1000><P Class=KRCC>하나\n<SYNC Start=1400><P Class=KRCC>&nbsp;\n<SYNC Start=2000><P Class=KRCC>둘'))
      .toEqual([[1000, 1400, '하나'], [2000, 5000, '둘'], [5000, 5500, '셋']]);
  });

  it('drops a clear timed before the line above it instead of sorting it into another line', () => {
    // The real `legalhigh.smi` gives 781 clears the time 2623, which falls inside its first line (0 to 5310).
    expect(only('<SYNC Start=0><P Class=KRCC>하나\n<SYNC Start=5310><P Class=KRCC>둘\n<SYNC Start=2623><P Class=KRCC>&nbsp;\n<SYNC Start=9000><P Class=KRCC>셋\n<SYNC Start=2623><P Class=KRCC>&nbsp;\n<SYNC Start=9900><P Class=KRCC>&nbsp;'))
      .toEqual([[0, 5310, '하나'], [5310, 9000, '둘'], [9000, 9900, '셋']]);
  });

  it('shows the later of two SYNCs at one time', () => {
    expect(only('<SYNC Start=100><P Class=KRCC>먼저\n<SYNC Start=100><P Class=KRCC>나중\n<SYNC Start=300><P Class=KRCC>&nbsp;')).toEqual([[100, 300, '나중']]);
    expect(only('<SYNC Start=100><P Class=KRCC>&nbsp;\n<SYNC Start=100><P Class=KRCC>글자\n<SYNC Start=300><P Class=KRCC>&nbsp;')).toEqual([[100, 300, '글자']]);
    expect(only('<SYNC Start=100><P Class=KRCC>글자\n<SYNC Start=100><P Class=KRCC>&nbsp;\n<SYNC Start=300><P Class=KRCC>끝')).toEqual([[300, 300 + LAST_CUE_MS, '끝']]);
  });
});

describe('rule 7: the last line', () => {
  it('ends a fixed time after it starts when nothing clears it', () => {
    expect(LAST_CUE_MS).toBe(5000);
    expect(only('<SYNC Start=1000><P Class=KRCC>하나\n<SYNC Start=4000><P Class=KRCC>마지막')).toEqual([[1000, 4000, '하나'], [4000, 9000, '마지막']]);
  });

  it('ends where the file clears it', () => {
    expect(only('<SYNC Start=4000><P Class=KRCC>마지막\n<SYNC Start=4700><P Class=KRCC>&nbsp;')).toEqual([[4000, 4700, '마지막']]);
  });

  it('honours an End the file states, but never past the next SYNC', () => {
    // `<SYNC Start=4561 End=7000>` is in one real file.
    expect(only('<SYNC Start=1000 End=2500><P Class=KRCC>하나\n<SYNC Start=4000 End=9999><P Class=KRCC>둘\n<SYNC Start=6000 End=5000><P Class=KRCC>셋\n<SYNC Start=8000 End=20000><P Class=KRCC>넷'))
      .toEqual([[1000, 2500, '하나'], [4000, 6000, '둘'], [6000, 8000, '셋'], [8000, 20000, '넷']]);
  });
});

describe('rule 8: tags inside the text', () => {
  it('keeps line breaks, bold, italic, underline and colour, and nothing else', () => {
    expect(only('<SYNC Start=0><P Class=KRCC><B>굵게</B> <i>기울임</i><br><u>밑줄</u> <font color="#ffff00">노랑</font> <font color=00ff00 face=굴림>초록</font> <font color=Gold>금</font><span> <s>지움</s></span>'))
      .toEqual([[0, LAST_CUE_MS, '<b>굵게</b> <i>기울임</i>\n<u>밑줄</u> <font color="#ffff00">노랑</font> <font color="#00ff00">초록</font> <font color="#ffd700">금</font> 지움']]);
  });

  it('puts ruby text in brackets', () => {
    expect(only('<SYNC Start=0><P Class=KRCC><ruby>君<rt>きみ</rt></ruby>の<ruby>指<rt>(ゆび)</rt></ruby><BR>너의 손가락')).toEqual([[0, LAST_CUE_MS, '君(きみ)の指(ゆび)\n너의 손가락']]);
  });

  it('decodes entities and escapes what would read as markup', () => {
    expect(only('<SYNC Start=0><P Class=KRCC>빵 &amp; 커피 &lt;3 &gt; 5&nbsp;유로 &#44032;')).toEqual([[0, LAST_CUE_MS, '빵 &amp; 커피 &lt;3 &gt; 5\u00a0유로 가']]);
  });

  it('collapses the line feeds and indentation a file is laid out with', () => {
    expect(only('<SYNC Start=0><P Class=KRCC>\n    첫 줄은   여기<br>\n    둘째 줄\n')).toEqual([[0, LAST_CUE_MS, '첫 줄은 여기\n둘째 줄']]);
  });

  it('starts each paragraph without the styles the one before left open', () => {
    expect(only('<SYNC Start=0><P Class=KRCC><font color=red><b>빨강\n<SYNC Start=100><P Class=KRCC>보통')).toEqual([[0, 100, '<b><font color="#ff0000">빨강</font></b>'], [100, 100 + LAST_CUE_MS, '보통']]);
  });
});

describe('rule 9: broken files', () => {
  it('removes comments between and inside lines', () => {
    expect(only('<SYNC Start=0><P Class=KRCC>하나\n<!-- Part 2 -->\n<SYNC Start=100><P Class=KRCC>둘\n<!--\nsub2smi by 누군가\nsync by 누군가\n-->\n<SYNC Start=200><P Class=KRCC>&nbsp;'))
      .toEqual([[0, 100, '하나'], [100, 200, '둘']]);
  });

  it('removes a comment that starts with <-- by mistake', () => {
    expect(only('<-- Open play menu, choose Captions and Subtiles, On if available -->\n<SYNC Start=0><P Class=KRCC>하나\n<-- Test comment 2 -->\n<SYNC Start=100><P Class=KRCC>둘'))
      .toEqual([[0, 100, '하나'], [100, 100 + LAST_CUE_MS, '둘']]);
  });

  it('keeps an arrow someone drew in the dialogue', () => {
    expect(only('<SYNC Start=0><P Class=KRCC>이쪽 <-- 저쪽\n<SYNC Start=100><P Class=KRCC>A --> B\n<SYNC Start=200><P Class=KRCC>A <--> B'))
      .toEqual([[0, 100, '이쪽 &lt;-- 저쪽'], [100, 200, 'A --&gt; B'], [200, 200 + LAST_CUE_MS, 'A &lt;--&gt; B']]);
  });

  it('does not let a comment that is never closed swallow the lines after it', () => {
    expect(only('<SYNC Start=0><P Class=KRCC>하나\n<!-- 닫지 않은 주석\n<SYNC Start=100><P Class=KRCC>둘\n<SYNC Start=200><P Class=KRCC>셋\n<!-- 다른 주석 -->\n<SYNC Start=300><P Class=KRCC>넷'))
      .toEqual([[0, 100, '하나'], [100, 200, '둘'], [200, 300, '셋'], [300, 300 + LAST_CUE_MS, '넷']]);
    expect(only('<SYNC Start=0><P Class=KRCC>하나\n<!-- 꺾쇠 하나로 닫은 주석 >\n<SYNC Start=100><P Class=KRCC>둘\n<SYNC Start=200><P Class=KRCC>A --> B'))
      .toEqual([[0, 100, '하나'], [100, 200, '둘'], [200, 200 + LAST_CUE_MS, 'A --&gt; B']]);
  });

  it('survives a STYLE comment that is never closed', () => {
    const text = sami('<SYNC Start=0><P Class=KRCC>하나\n<SYNC Start=100><P Class=KRCC>둘 --> 셋').replace('-->\n</STYLE>', '</STYLE>');
    expect(parseSami(text)).toEqual([{ className: 'KRCC', name: '한국어', language: 'ko', cues: [{ start: 0, end: 100, text: '하나' }, { start: 100, end: 100 + LAST_CUE_MS, text: '둘 --&gt; 셋' }] }]);
  });

  it('survives a STYLE block that is never closed', () => {
    const text = sami('<SYNC Start=0><P Class=KRCC>하나').replace('-->\n</STYLE>\n</HEAD>\n<BODY>', '');
    expect(parseSami(text)).toEqual([{ className: 'KRCC', name: '한국어', language: 'ko', cues: [{ start: 0, end: LAST_CUE_MS, text: '하나' }] }]);
  });

  it('closes a font tag the file leaves open, at the end of its paragraph', () => {
    expect(only('<SYNC Start=0><P Class=KRCC><font color="#ec14bd">분홍<br><font color=Lime>연두\n<SYNC Start=100><P Class=KRCC>보통</font>\n<SYNC Start=200><P Class=KRCC>&nbsp;'))
      .toEqual([[0, 100, '<font color="#ec14bd">분홍</font>\n<font color="#00ff00">연두</font>'], [100, 200, '보통']]);
  });

  it('reads a SYNC whose > is missing, and keeps the words of a P whose > is missing', () => {
    // Both are in a real file: `<SYNC Start=2Lorem ipsum<P Class=KRCC>` and `<P Class=KRCC한 시간이나 …`.
    expect(only('<SYNC Start=2Lorem ipsum<P Class=KRCC>dolor\n<SYNC Start=30><P Class=KRCC>&nbsp;\n<SYNC Start=50><P Class=KRCC>\n<P Class=KRCC한 시간이나 기다리게\n<\n<SYNC Start=70><P Class=KRCC>&nbsp;'))
      .toEqual([[2, 30, 'Lorem ipsum\ndolor'], [50, 70, '&lt;P Class=KRCC한 시간이나 기다리게 &lt;']]);
  });

  it('keeps stray angle brackets as text', () => {
    expect(only('<SYNC Start=0><P Class=KRCC>\n지금> 지금< 지금\n<\n<SYNC Start=100><P Class=KRCC>&nbsp;')).toEqual([[0, 100, '지금&gt; 지금&lt; 지금 &lt;']]);
  });

  it('stops a line at </BODY> and still reads a SYNC after it', () => {
    expect(only('<SYNC Start=0><P Class=KRCC>하나\n</BODY>\n</SAMI>\n광고 문구\n<SYNC Start=100><P Class=KRCC>둘\n</body>붙은 글자')).toEqual([[0, 100, '하나'], [100, 100 + LAST_CUE_MS, '둘']]);
  });

  it('reads a file that starts with a byte order mark or has Windows line ends', () => {
    expect(cues(parseSami(`\ufeff${sami('<SYNC Start=0><P Class=KRCC>하나<br>\r\n둘\r\n<SYNC Start=100><P Class=KRCC>&nbsp;').replace(/\n/g, '\r\n')}`)[0])).toEqual([[0, 100, '하나\n둘']]);
  });

  it('gives no tracks for text that is not SAMI', () => {
    for (const text of ['', 'plain text', '<html><body><p class=x>hello</p></body></html>', '1\n00:00:01,000 --> 00:00:02,000\nhello\n', '<SAMI><BODY></BODY></SAMI>',
      '<SYNC', '<SYNC Start=', '<SYNC Start=1>', '<SYNC Start=1><P Class=KRCC>', '<\0S\0Y\0N\0C\0 \0S\0t\0a\0r\0t\0=\x001\0>\0a\0']) expect(parseSami(text)).toEqual([]);
  });

  it('never makes a cue without length, out of order or overlapping, whatever it is fed', () => {
    const pieces = ['<SYNC Start=%>', '<sync start="%">', '<SYNC Start=% End=%>', '<SYNC Start=%', '<SYNC>', '<P Class=KRCC>', '<P Class=ENCC>', '<P>', '<P Class=KRCC', '</BODY>', '가', 'a', ' ', '\n',
      '&nbsp;', '<br>', '<b>', '</b>', '<font color=red>', '</font>', '<!--', '-->', '<--', '<', '>', '&', '<ruby>', '<rt>', '\0', '{', '\\N'];
    let seed = 20261205;
    const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let round = 0; round < 3000; round++) {
      let text = '';
      for (let count = 2 + Math.floor(random() * 30); count > 0; count--) {
        text += pieces[Math.floor(random() * pieces.length)].replace(/%/g, () => String(Math.floor(random() * 40) * 50));
      }
      for (const track of parseSami(text)) {
        expect(track.cues.length, text).toBeGreaterThan(0);
        track.cues.forEach((cue, index) => {
          expect(cue.end, text).toBeGreaterThan(cue.start);
          expect(cue.text, text).not.toBe('');
          if (index) expect(cue.start, text).toBeGreaterThanOrEqual(track.cues[index - 1].end);
        });
      }
    }
  });

  it('reads a megabyte of anything in about the time of a megabyte of subtitles', () => {
    const fill = (unit: string) => unit.repeat(Math.ceil((1 << 20) / unit.length));
    const inputs = [fill('<'), fill('<!--'), `<SYNC Start=1>${fill('<-- ')}`, `${fill('<!-- x <SYNC Start=3> ')}-->`, fill('<SYNC Start=1 '), fill('<SYNC Start=5><P Class=KRCC>x'),
      `<SYNC Start=5>${fill('<P Class=KRCC>x')}`, `<SYNC Start=1><P>${fill('<font color=red>a')}`, `<SYNC Start=1><P>${fill('<b>&nbsp;</b>&nbsp;')}`, `<SYNC Start=1><P>${fill('&nbsp;')}x`,
      `<SYNC Start=1><P>${fill('<a.b.c.d')}`, `<STYLE>${fill('.a{')}`, `<STYLE>.${fill('a')}`,
      Array.from({ length: 30_000 }, (_, index) => `<SYNC Start=${index}><P Class=c${index}>x`).join('')];
    const started = performance.now();
    for (const input of inputs) parseSami(input);
    // Each takes well under 0.2 s on a laptop; a quadratic step anywhere would take minutes.
    expect(performance.now() - started).toBeLessThan(20_000);
    expect(parseSami(inputs[inputs.length - 1]).length).toBe(32);
  }, 30_000);
});
