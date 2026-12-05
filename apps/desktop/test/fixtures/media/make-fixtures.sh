#!/usr/bin/env bash
# Makes the video player's test files. They are committed; run this only to change them.
# Needs ffmpeg with libx264, libx265, mpeg4, aac, ac3 and libmp3lame, and iconv.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
ff() { ffmpeg -hide_banner -loglevel error -y "$@"; }

# quadrants.mp4: red, green / blue, white. A flipped picture or swapped colour channels show at once.
ff -f lavfi -i "color=red:s=160x90:r=10:d=10" -f lavfi -i "color=lime:s=160x90:r=10:d=10" \
   -f lavfi -i "color=blue:s=160x90:r=10:d=10" -f lavfi -i "color=white:s=160x90:r=10:d=10" \
   -f lavfi -i "sine=frequency=440:duration=10" \
   -filter_complex "[0][1]hstack[top];[2][3]hstack[bottom];[top][bottom]vstack[v]" -map "[v]" -map 4:a \
   -c:v libx264 -preset veryslow -crf 30 -pix_fmt yuv420p -g 10 -c:a aac -b:a 32k -ac 1 -flags +bitexact -movflags +faststart quadrants.mp4

# sideways.mp4: the same picture stored lying on its side with a note to turn it, as a phone held upright records.
# Shown as the note says it is the quadrants picture again.
ff -i quadrants.mp4 -vf "transpose=cclock" -c:v libx264 -preset veryslow -crf 30 -pix_fmt yuv420p -g 10 -an -flags +bitexact "$work/turned.mp4"
ff -display_rotation -90 -i "$work/turned.mp4" -c copy -flags +bitexact -movflags +faststart sideways.mp4

# film.mkv: two sound tracks, a subtitle track of its own and three chapters; film.smi lies beside it.
cat > "$work/chapters.txt" <<'CHAPTERS'
;FFMETADATA1
[CHAPTER]
TIMEBASE=1/1000
START=0
END=4000
title=Opening
[CHAPTER]
TIMEBASE=1/1000
START=4000
END=8000
title=Middle
[CHAPTER]
TIMEBASE=1/1000
START=8000
END=12000
title=Ending
CHAPTERS
cat > "$work/embedded.srt" <<'SUBTITLE'
1
00:00:00,500 --> 00:00:03,500
Embedded line one

2
00:00:05,000 --> 00:00:07,500
Embedded line two
SUBTITLE
ff -f lavfi -i "testsrc=size=320x180:rate=10:duration=12" -f lavfi -i "sine=frequency=440:duration=12" -f lavfi -i "sine=frequency=660:duration=12" \
   -i "$work/embedded.srt" -i "$work/chapters.txt" -map 0:v -map 1:a -map 2:a -map 3:s -map_metadata 4 \
   -c:v libx264 -preset veryslow -crf 32 -pix_fmt yuv420p -g 10 -c:a aac -b:a 32k -ac 1 -c:s srt \
   -metadata:s:a:0 language=eng -metadata:s:a:0 title=Original -metadata:s:a:1 language=kor -metadata:s:a:1 title=Dub -metadata:s:s:0 language=eng -fflags +bitexact -flags +bitexact film.mkv

# film.smi: the usual Korean subtitle file, in CP949 with a Korean and an English class.
cat > "$work/film.smi" <<'SAMI'
<SAMI>
<HEAD>
<TITLE>Setdown test film</TITLE>
<STYLE TYPE="text/css">
<!--
P { margin-left:8pt; margin-right:8pt; margin-bottom:2pt; margin-top:2pt; text-align:center; font-size:20pt; font-family:굴림, sans-serif; font-weight:normal; color:white; }
.KRCC { Name:한국어; lang:ko-KR; SAMIType:CC; }
.ENCC { Name:English; lang:en-US; SAMIType:CC; }
-->
</STYLE>
</HEAD>
<BODY>
<SYNC Start=200><P Class=KRCC>첫 번째 한글 자막
<SYNC Start=200><P Class=ENCC>First English line
<SYNC Start=3000><P Class=KRCC>&nbsp;
<SYNC Start=3000><P Class=ENCC>&nbsp;
<SYNC Start=3500><P Class=KRCC>두 번째 줄은<br><font color="#ffff00">노란색</font>이다
<SYNC Start=3500><P Class=ENCC>The second line<br>has a <font color="#ffff00">yellow</font> word
<SYNC Start=6500><P Class=KRCC>&nbsp;
<SYNC Start=6500><P Class=ENCC>&nbsp;
<SYNC Start=7000><P Class=KRCC>세 번째 자막
<SYNC Start=7000><P Class=ENCC>Third English line
<SYNC Start=11000><P Class=KRCC>&nbsp;
<SYNC Start=11000><P Class=ENCC>&nbsp;
</BODY>
</SAMI>
SAMI
iconv -f UTF-8 -t CP949 "$work/film.smi" | sed 's/$/\r/' > film.smi

# old.avi: MPEG-4 Part 2 with MP3 in AVI, which the page's own video element cannot play.
ff -f lavfi -i "smptebars=size=160x120:rate=10:duration=4" -f lavfi -i "sine=frequency=330:duration=4" -c:v mpeg4 -q:v 9 -c:a libmp3lame -b:a 32k -ac 1 old.avi

# hevc.mkv: 10-bit HEVC with AC-3.
ff -f lavfi -i "testsrc=size=320x180:rate=10:duration=3" -f lavfi -i "sine=frequency=550:duration=3" \
   -c:v libx265 -preset slow -crf 34 -pix_fmt yuv420p10le -x265-params log-level=error -c:a ac3 -b:a 64k -ac 1 -fflags +bitexact -flags +bitexact hevc.mkv
ls -l quadrants.mp4 sideways.mp4 film.mkv film.smi old.avi hevc.mkv
