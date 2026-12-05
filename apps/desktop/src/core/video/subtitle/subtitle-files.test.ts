import { describe, expect, it } from 'vitest';
import { matchSubtitleFiles, SUBTITLE_DIRECTORIES, SUBTITLE_EXTENSIONS, type SubtitleFileCandidate } from './subtitle-files';

const here = (...names: string[]): SubtitleFileCandidate[] => names.map(name => ({ directory: '', name }));
const found = (video: string, candidates: SubtitleFileCandidate[]) => matchSubtitleFiles(video, candidates)
  .map(match => `${match.directory ? `${match.directory}/` : ''}${match.name} ${match.rank}${match.language ? ` ${match.language}` : ''}`);

describe('what counts as a subtitle file', () => {
  it('uses mpv\'s extension list and Cine\'s folders', () => {
    expect(SUBTITLE_EXTENSIONS).toEqual(['ass', 'idx', 'lrc', 'mks', 'pgs', 'rt', 'sami', 'sbv', 'scc', 'smi', 'srt', 'srv3', 'ssa', 'sub', 'sup', 'utf', 'utf-8', 'utf8', 'vtt', 'ytt']);
    expect(SUBTITLE_DIRECTORIES).toEqual(['sub', 'subs', 'subtitles', 'Sub', 'Subs', 'Subtitles', 'srt', 'srts', 'Srt', 'Srts']);
  });

  it('ignores files with other extensions, with none, and the video itself', () => {
    expect(found('movie.mkv', here('movie.mkv', 'movie.txt', 'movie.nfo', 'movie', 'movie.srt.bak', '.srt', 'movie.', 'movie.SMI', 'movie.Srt')))
      .toEqual(['movie.SMI exact', 'movie.Srt exact']);
  });
});

describe('which files belong to a video', () => {
  it('puts the exact name first, then name and language, then names that contain the video\'s', () => {
    expect(found('영화.mkv', here('영화 예고편.srt', '영화.kor.smi', '영화.smi', '[자막] 영화.srt', '영화.ko.srt', '영화.1080p.en.srt', '다른 영화.srt', '전혀 다름.srt')))
      .toEqual(['영화.smi exact', '영화.ko.srt language ko', '영화.kor.smi language ko', '영화.1080p.en.srt contains en', '[자막] 영화.srt contains', '다른 영화.srt contains', '영화 예고편.srt contains']);
  });

  it('keeps names within one rank in the order a folder shows them', () => {
    expect(found('ep.mkv', here('ep.zh.srt', 'ep.srt', 'ep.en.srt', 'ep.ass', 'ep.ko.srt', 'ep part10.srt', 'ep part2.srt')))
      .toEqual(['ep.ass exact', 'ep.srt exact', 'ep.en.srt language en', 'ep.ko.srt language ko', 'ep.zh.srt language zh', 'ep part2.srt contains', 'ep part10.srt contains']);
  });

  it('puts the video\'s own folder before the subtitle folders, in their listed order', () => {
    const candidates = [{ directory: 'Subs', name: 'movie.srt' }, { directory: 'subs', name: 'movie.ko.srt' }, { directory: 'sub', name: 'movie.srt' }, { directory: '', name: 'movie.srt' },
      { directory: '', name: 'movie.en.srt' }, { directory: 'elsewhere', name: 'movie.srt' }];
    expect(found('movie.mp4', candidates)).toEqual(['movie.srt exact', 'sub/movie.srt exact', 'Subs/movie.srt exact', 'elsewhere/movie.srt exact', 'movie.en.srt language en', 'subs/movie.ko.srt language ko']);
  });

  it('reads the language tag as mpv does: two or three letters, subtags, brackets, flag words', () => {
    expect(found('movie.mkv', here('movie.eng.srt', 'movie.pt-BR.srt', 'movie.zh-Hant.srt', 'movie.en.sdh.srt', 'movie.ko.forced.srt', 'movie(ja).srt', 'movie[fr].srt', 'movie.KOR.SRT')))
      .toEqual(['movie.en.sdh.srt language en', 'movie.eng.srt language en', 'movie.ko.forced.srt language ko', 'movie.KOR.SRT language ko', 'movie.pt-BR.srt language pt',
        'movie.zh-Hant.srt language zh', 'movie(ja).srt language ja', 'movie[fr].srt language fr']);
  });

  it('ranks any two or three letters as a tag, but names a language only when it is one', () => {
    expect(found('movie.mkv', here('movie.xyz.srt', 'movie.kr.smi', 'movie.cd1.srt', 'movie.final.srt', 'movie.hi.srt', 'movie.und.srt')))
      .toEqual(['movie.kr.smi language ko', 'movie.und.srt language', 'movie.xyz.srt language', 'movie.cd1.srt contains', 'movie.final.srt contains', 'movie.hi.srt contains']);
  });

  it('reports the language of a file whose name is the video\'s, tag and all', () => {
    expect(found('movie.ko.mkv', here('movie.ko.srt', 'movie.srt'))).toEqual(['movie.ko.srt exact ko']);
  });

  it('compares names without case', () => {
    expect(found('Movie.MKV', here('movie.srt', 'MOVIE.EN.SRT', 'MOVIE extra.srt'))).toEqual(['movie.srt exact', 'MOVIE.EN.SRT language en', 'MOVIE extra.srt contains']);
  });

  it('matches a Korean name whether it is composed or decomposed', () => {
    const composed = '영화 한 편', decomposed = composed.normalize('NFD');
    expect(decomposed).not.toBe(composed);
    expect(found(`${decomposed}.mkv`, here(`${composed}.smi`, `${composed}.ko.srt`))).toEqual([`${composed}.smi exact`, `${composed}.ko.srt language ko`]);
    expect(found(`${composed}.mkv`, here(`${decomposed}.smi`))).toEqual([`${decomposed}.smi exact`]);
  });

  it('gives back the candidate\'s own directory and name', () => {
    expect(matchSubtitleFiles('Movie.mkv', [{ directory: 'Subs', name: 'MOVIE.Kor.Smi' }])).toEqual([{ directory: 'Subs', name: 'MOVIE.Kor.Smi', rank: 'language', language: 'ko' }]);
  });

  it('takes the video\'s name from a path, and keeps full stops inside it', () => {
    expect(found('/home/me/영상/Show.S01E02.1080p.mkv', here('Show.S01E02.1080p.smi', 'Show.S01E02.1080p.ko.srt', 'Show.S01E01.1080p.smi', 'Show.smi')))
      .toEqual(['Show.S01E02.1080p.smi exact', 'Show.S01E02.1080p.ko.srt language ko']);
    expect(found('C:\\영상\\movie.avi', here('movie.smi'))).toEqual(['movie.smi exact']);
  });

  it('leaves out a .sub that has its .idx beside it', () => {
    expect(found('movie.mkv', [...here('movie.sub', 'movie.idx', 'movie.en.sub'), { directory: 'subs', name: 'movie.sub' }]))
      .toEqual(['movie.idx exact', 'subs/movie.sub exact', 'movie.en.sub language en']);
  });

  it('finds nothing for a video without a name, and never throws', () => {
    expect(matchSubtitleFiles('', here('a.srt'))).toEqual([]);
    expect(matchSubtitleFiles('.mkv', here('.mkv.srt'))).toEqual([{ directory: '', name: '.mkv.srt', rank: 'exact', language: '' }]);
    expect(matchSubtitleFiles('movie.mkv', [])).toEqual([]);
    expect(matchSubtitleFiles('a.mkv', here('', '.', '..', 'a..srt', 'a.-.srt', 'a.).srt', 'a.].srt', 'a.().srt', 'a.sdh.srt', 'a(sdh).srt', 'a.-ko.srt')).map(match => match.name).sort())
      .toEqual(['a(sdh).srt', 'a.().srt', 'a.).srt', 'a.-.srt', 'a.-ko.srt', 'a..srt', 'a.].srt', 'a.sdh.srt'].sort());
  });
});
