# Resonant Voice on Windows with an NVIDIA graphics card (RTX 50 series included).
#
#   cd voice
#   powershell -ExecutionPolicy Bypass -File install.ps1
#
# It makes three private Pythons (3.12, fetched by uv; the system's Python is left alone):
#   .venv         the server, Cohere Transcribe 2 (words) and CED (sounds)
#   .venv-tone    MOSS-Audio (voice tone), which needs an older transformers
#   .venv-speech  Qwen3-TTS (speaking), which needs another older transformers
# and writes .env with where they are. Models download the first time the server starts,
# from their makers' own releases (about 18 GB in all). -NoTone skips voice tone, -NoSpeech
# skips speaking. -HfCache <folder> reuses Hugging Face downloads already on this machine.
param([switch]$NoTone, [switch]$NoSpeech, [string]$HfCache = "")

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

# PyTorch for CUDA 13: the first builds with RTX 50 (Blackwell) support on Windows.
$TorchIndex = "https://download.pytorch.org/whl/cu130"
$MossCommit = "66326e6e0db34f036c86a76ba005efa4830c69dd"

function Step($words) { Write-Host "`n== $words" -ForegroundColor Cyan }

Step "uv (installs into your user folder)"
if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
  python -m pip install --user --quiet uv
  function uv { python -m uv @args }
}
uv --version

Step "The server's Python (.venv)"
uv venv --python 3.12 --allow-existing .venv
$py = Join-Path $PSScriptRoot ".venv\Scripts\python.exe"
uv pip install --python $py torch torchaudio --index-url $TorchIndex
# Keep that PyTorch: a later install must never swap it for the processor-only build.
& $py -c "import torch;print(f'torch=={torch.__version__}')" | Set-Content -Encoding ascii constraints.txt
uv pip install --python $py -c constraints.txt -e ".[models]" `
  "sherpa-onnx==2.0.4+cuda12.cudnn9" -f https://k2-fsa.github.io/sherpa/onnx/cuda.html `
  "nvidia-cuda-runtime-cu12==12.9.*" "nvidia-cublas-cu12==12.9.*" "nvidia-cudnn-cu12==9.*" `
  "nvidia-cufft-cu12" "nvidia-curand-cu12" "nvidia-cuda-nvrtc-cu12==12.9.*"
& $py -c "import torch;assert torch.cuda.is_available(),'no CUDA';print('Card:',torch.cuda.get_device_name(0))"

$envLines = @()
if (-not $NoTone) {
  Step "Voice tone's Python (.venv-tone) and MOSS-Audio's code"
  if (-not (Test-Path vendor\MOSS-Audio\.git)) {
    git clone --quiet https://github.com/OpenMOSS/MOSS-Audio.git vendor\MOSS-Audio
  }
  git -C vendor\MOSS-Audio fetch --quiet origin $MossCommit
  git -C vendor\MOSS-Audio checkout --quiet $MossCommit
  uv venv --python 3.12 --allow-existing .venv-tone
  $tpy = Join-Path $PSScriptRoot ".venv-tone\Scripts\python.exe"
  uv pip install --python $tpy torch torchaudio --index-url $TorchIndex
  & $tpy -c "import torch;print(f'torch=={torch.__version__}')" | Set-Content -Encoding ascii constraints-tone.txt
  uv pip install --python $tpy -c constraints-tone.txt "transformers==4.57.1" "bitsandbytes==0.51.0" accelerate `
    safetensors numpy soundfile tiktoken einops scipy tqdm packaging requests
  $envLines += "RESONANT_VOICE_TONE_PYTHON=$tpy"
  $envLines += "RESONANT_VOICE_MOSS_CODE=$(Join-Path $PSScriptRoot 'vendor\MOSS-Audio')"
}
if (-not $NoSpeech) {
  Step "Speaking's Python (.venv-speech)"
  uv venv --python 3.12 --allow-existing .venv-speech
  $spy = Join-Path $PSScriptRoot ".venv-speech\Scripts\python.exe"
  uv pip install --python $spy torch torchaudio --index-url $TorchIndex
  & $spy -c "import torch;print(f'torch=={torch.__version__}')" | Set-Content -Encoding ascii constraints-speech.txt
  # qwen-tts without its demo's web toolkit (gradio): only what speaking needs.
  uv pip install --python $spy -c constraints-speech.txt --no-deps "qwen-tts==0.1.1"
  uv pip install --python $spy -c constraints-speech.txt "transformers==4.57.3" "accelerate==1.12.0" `
    librosa soundfile sox onnxruntime einops numpy huggingface_hub
  & $spy -c "from qwen_tts import Qwen3TTSModel;print('qwen-tts ready')"
  $envLines += "RESONANT_VOICE_SPEECH_PYTHON=$spy"
}
if ($HfCache) { $envLines += "RESONANT_VOICE_HF_CACHE=$HfCache" }

Step "Settings (.env)"
$keep = @()
if (Test-Path .env) {
  $keep = Get-Content .env | Where-Object { $_ -notmatch '^(RESONANT_VOICE_TONE_PYTHON|RESONANT_VOICE_MOSS_CODE|RESONANT_VOICE_SPEECH_PYTHON|RESONANT_VOICE_HF_CACHE)=' }
}
($keep + $envLines) | Set-Content -Encoding utf8 .env
Get-Content .env

Step "Done"
Write-Host "Start it:      pm2 start ecosystem.config.cjs; pm2 save"
Write-Host "Other machines: tailscale serve --bg --https=8443 http://127.0.0.1:7870"
Write-Host "The page:      http://localhost:7871"
if (-not $NoSpeech) {
  Write-Host "A voice:       .venv\Scripts\resonant-voice add-voice NAME clip.wav --text `"its exact words`" --default"
}
