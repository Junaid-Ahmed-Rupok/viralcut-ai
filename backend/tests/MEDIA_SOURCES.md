# Test media sources and licenses

All test videos are generated at test time by FFmpeg; none are downloaded.

| Clip | How it is made | Source and license |
|---|---|---|
| talk.mp4 | FFmpeg `testsrc2` pattern with a 220 Hz tone that pauses every 3 seconds | Generated, no license needed |
| noaudio.mp4 | FFmpeg `testsrc2`, no sound | Generated |
| old.mkv | FFmpeg `testsrc`, MPEG-4 Part 2 video and MP3 audio in Matroska (a format browsers cannot play) | Generated |
| broken.mp4 | A few bytes of a file header followed by junk | Generated |
| face.mp4, twofaces.mp4 | `grace_hopper.jpg` moved across a coloured background | Photograph of Rear Admiral Grace M. Hopper, 1984, by James S. Davis, United States Navy. A work of the United States federal government, so in the **public domain**. The file ships with Matplotlib's sample data. |

The speech in automated tests comes from a fake transcriber that lays out a
fixed English script. A real speech-model run needs the faster-whisper model,
which could not be downloaded in the build environment (see PROGRESS.md).
