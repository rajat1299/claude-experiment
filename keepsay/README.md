# Keepsay

A printed picture that holds a voice. The picture is drawn with thousands of tiny diagonal strokes. How thick a stroke is draws the photo; which way it leans is a bit of a recording. Photograph the print and it speaks. There's no link, no server and no file behind it.

- A 4 × 6 inch print holds about 15 seconds in full detail, or about 32 seconds with a rougher sound.
- Tears, stains and scribbles cost a little detail everywhere instead of a word somewhere. When too much is gone it says so. It never makes up a voice.
- Close-ups and torn pieces add up, in any order.
- It can be sent as a picture too. Shrinking, poor JPEGs and screenshots don't silence it unless they're extreme.
- Making and reading both happen in the browser. Nothing is uploaded.

It's a keepsake, not a backup. Keep the original recording too.

## Run it

The page needs two things that aren't in the repository because they're big: the runtime (15 MB) and the voice model (140 MB).

    npm pack onnxruntime-web@1.31.1       # copy dist/ort.wasm.min.mjs and dist/ort-wasm-simd-threaded.{mjs,wasm} into vendor/
    python tools/slim_models.py encoder_model_fp16.onnx decoder_model_q4f16.onnx models
    curl -Lo models/quiet.onnx https://raw.githubusercontent.com/Xiaobin-Rong/gtcrn/main/stream/onnx_models/gtcrn_simple.onnx
    python tools/pack_models.py models
    python -m http.server                 # then open /index.html

The two ONNX files come from `onnx-community/kyutai-mimi-ONNX` on Hugging Face (revision 992dd4d5). `slim_models.py` keeps the first 16 of Mimi's 32 layers and prints checksums.

    npm test

## What's here

| | |
|---|---|
| `FORMAT.md` | the written format, enough to build another reader from |
| `src/code.js`, `src/layout.js` | error correction, and which stroke carries what |
| `src/engrave.js`, `src/pdf.js` | drawing the picture, and a print-size PDF |
| `src/lattice.js`, `src/read.js`, `src/pile.js` | finding strokes in a photo, reading them, adding photos together |
| `src/voice.js`, `src/quiet.js`, `worker.js` | voice to numbers and back, and taking out hum |
| `index.html`, `app.js` | the page |
| `reader.html`, `src/keep.js` | a small reader, and folding it into one file that works offline |
| `tools/` | a deliberately bad camera, and the scripts that test the reader against it |

## How well it reads

Everything here is simulated (`tools/camera.py`, `tools/output.py`). No real printer or phone has been tried yet.

- 200 random photos, each with tilt, blur, noise, bad light and usually damage, never used while building the reader: 199 read, 196 of them in full. An earlier untouched set of 200 also gave 199. Median 2.4 seconds in Node on a 4-core machine with four running at once.
- 186 single-problem photos: 183 read. The three misses each show less than half the picture.
- Photos processed the way phones do it (noise removal, local contrast, heavy sharpening) or taken from far away: 54 of 54.
- Crumpled, folded, rained on, behind glass, or photocopied up to four copies deep (`tools/hard.py`): 54 of 54. These are gentler than life in one way: the paper is always flattened out again first.
- Prints from a simulated photo lab (300 dots per inch, contrast pushed, up to 5% trimmed off each edge), photographed: 45 of 45 across all five sizes.
- The digital picture, shrunk to 1600 pixels and saved twice as a poor JPEG: 15 of 15 across every print size. The 4 × 6 also survives 1280 pixels. No real chat app has been tried.
- No photo in any set gave a wrong voice. Each part of the recording carries a checksum and is dropped if it doesn't match.
- Phone-quality recordings: a speaker-recognition model matched the rebuilt voice to the right person for 38 of 40. Word errors rose from 3.6% to 7.7%.
- With a loud hum or fan behind the voice, the optional noise removal cut word errors from 22% to 17%, and from 59% to 43% when the hum was as loud as the voice. It made clean recordings, voicemails and background chatter slightly worse, so it's off unless asked for.
- Mandarin, Arabic, Spanish and Swahili came through with small losses. Hindi lost noticeably more, though the transcriber used to measure it is weak on Hindi too.

## What it can't do

- **It hasn't met the real world yet.** Every number above comes from simulated printers, cameras and damage. The likeliest surprises are cheap home printers on plain paper, glossy paper under a lamp, and phones that sharpen or smooth harder than the simulation does.
- **It hasn't run on an actual phone.** Making, reading, playing, saving, the camera and the microphone all work in Chromium and in WebKit 2.52, the engine under Safari. The iPhone's own limits (memory, sound, camera quality) are untested.
- **It rebuilds the voice; it doesn't replay it.** Sixteen numbers, twelve and a half times a second, are turned back into speech by a network. It sounds like the person, but small things such as breath, a room or a laugh can shift. Listen before printing.
- **It's short.** About 15 seconds in full detail on a 4 × 6, a minute on an 8 × 10.
- **It needs a reader.** An ordinary camera app shows a picture and nothing else. Give the person this page's address or the one-file reader.
- **The one-file reader is 100 MB and needs a computer.** iPhones can't run a saved page from the Files app. It opened and read a photo in seconds in one test here and took half a minute in another.
- **Anyone who has the picture can hear it.** There's no password.
- **8 × 10 pictures don't survive chat apps well.** They read at 1600 pixels but not at 1280. The smaller sizes do.

## Credits

Voice model: Mimi by Kyutai, CC BY 4.0. Runtime: ONNX Runtime Web, MIT. Noise removal: GTCRN by Xiaobin Rong, MIT. The pictures and recordings in `samples/` are credited at the bottom of the page.

Ideas that came first: Xerox's DataGlyphs drew pictures with leaning strokes that carry data, and Olympus's ScanTalk put sound on paper in the 1990s. HeardForever and TinyVoice put voices in QR codes.
