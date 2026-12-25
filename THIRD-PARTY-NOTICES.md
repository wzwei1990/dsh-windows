# Third-party notices

dsh-windows is an unofficial plugin for DeepSeek Harness. The Windows native
voice-capture helper under `prebuilds/win32-x64/` is redistributed from the
open-source project **dsh-orb** (`mini-yifan/dsh-orb-cordis`), whose Windows
capture helper uses WASAPI loopback + WebRTC Audio Processing (AEC3).

Source: https://github.com/mini-yifan/dsh-orb-cordis
Files: `packages/voice/prebuilds/win32-x64/*` (the executable is renamed
`dsh-windows-voice-capture.exe`; DLLs are unmodified).

## dsh-orb (MIT)

MIT License

Copyright (c) 2026 mini-yifan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## WebRTC Audio Processing (webrtc-audio-processing)

- https://gitlab.freedesktop.org/pulseaudio/webrtc-audio-processing
- License: BSD-3-Clause (Google WebRTC audio processing, packaged by PulseAudio)

`libwebrtc-audio-processing-1-3.dll` is the unmodified MSYS2 UCRT64 build
redistributed with the Windows capture helper.

```
BSD 3-Clause License

Copyright (c) 2011, Google Inc.
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors
   may be used to endorse or promote products derived from this software
   without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## Abseil (abseil-cpp)

- https://abseil.io
- Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0)

Abseil is linked into `libwebrtc-audio-processing-1-3.dll`; no Abseil source
or headers are redistributed here.

## MSYS2 mingw-w64 runtime

- `libstdc++-6.dll`, `libgcc_s_seh-1.dll`: GPL-3.0-or-later WITH the GCC
  Runtime Library Exception 3.1
  (https://www.gnu.org/licenses/gcc-exception-3.1.html), redistributed as
  runtime libraries next to the executable as permitted by the exception.
- `libwinpthread-1.dll`: MIT / BSD-style terms from the mingw-w64 project
  (https://mingw-w64.org).

## Local keyword spotting

- `src/kws.ts` adapts the wake-phrase tokenization approach from dsh-orb
  (`packages/voice/src/keywords.ts`, MIT, Copyright (c) 2026 mini-yifan).
- `pinyin-pro` (MIT) is used to convert Chinese wake phrases into pinyin
  tokens; see https://github.com/zh-lx/pinyin-pro.
- `sherpa-onnx-node` / `sherpa-onnx` (Apache License 2.0,
  https://github.com/k2-fsa/sherpa-onnx) provides `KeywordSpotter`.
- `dsh-orb-kws@2026.10.0` redistributes a subset of
  `sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20`
  (https://github.com/k2-fsa/sherpa-onnx/releases/tag/kws-models,
  Apache License 2.0) as an npm data package. The package is installed as a
  runtime dependency, not vendored in this repository.
