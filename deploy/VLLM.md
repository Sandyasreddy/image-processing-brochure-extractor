# Vision service: vLLM on the office box

The classifier (qwen2.5-VL 7B) is served by **vLLM** on the office box. It
replaced Ollama on 2026-09-24. This page covers why we switched, how it is set
up, how to operate it, and the CPU fault we found along the way.

---

## At a glance

| | |
|---|---|
| Host | `devbox`, 10.0.0.1 (office LAN only; Tailscale is not installed) |
| GPU | RTX 4080 SUPER, 16 GB, driver 595.91 |
| OS | Ubuntu 26.04, kernel 7.0 |
| Service | `vllm.service` (system unit, enabled at boot) |
| Endpoint | `http://10.0.0.1:8000/v1/chat/completions` (OpenAI-compatible) |
| Model | `Qwen/Qwen2.5-VL-7B-Instruct-AWQ`, served as **`qwen2.5vl:7b`** |
| Install | `/opt/vllm/venv` (vLLM 0.30.0, torch 2.13, Python 3.12 via uv) |
| Model cache | `/opt/vllm/hf-cache` |
| GPU memory | ~14 GB held for as long as the service runs |
| Startup | ~45 s from start to serving |
| Companion unit | `cpu-offline-bad-cores.service` (see [the CPU fault](#the-cpu-fault)) |

---

## Why vLLM instead of Ollama

Ollama answers one request at a time. When several requests arrive together,
they wait in line instead of running together. Classification is the slow step
of an extraction, so the goal was to run many figures through the model at
once.

vLLM runs concurrent requests together on the GPU in a single pass (continuous
batching), and it loads the AWQ 4-bit checkpoint through its Marlin kernels.
It also preallocates its memory at startup. That removes the Ollama failure
where the GPU buffer grew to fit the largest request it had ever seen until it
ran out of memory.

**Measured on this box with 24 real brochure crops and the app's full prompt:**

| Setup | Time per figure |
|---|---|
| Ollama (before) | 1–5 s |
| vLLM, one request at a time | ~0.55 s (median 552 ms, range 523–605 ms) |
| vLLM, 24 requests at once | ~0.37 s each (8.8 s total) |

With a short prompt, 72 crops took 9.6 s one at a time and 1.0 s all at once,
a 9.5× speedup. The full prompt gains less because generating the longer JSON
reply takes a bigger share of each request.

> The app currently classifies **one figure at a time** (`services/jobs/extract.ts`),
> so today it gets the per-request speedup but not the parallel one. Wiring
> `vlmConcurrency` into the extract loop is the next step.

### Options we considered and rejected

- **Ollama with `OLLAMA_NUM_PARALLEL`.** Cheaper to set up, but it only
  interleaves requests rather than truly batching them, for an estimated
  1.5–2.5×.
- **ds4 (antirez).** Only runs its own models (DeepSeek, GLM and others), not
  Qwen2.5-VL. It is designed for huge Mixture-of-Experts models used by one
  person interactively, not for batch throughput.
- **SparseGPT.** There is no ready-made sparse Qwen2.5-VL, and pruning costs
  accuracy.
- **GPTQ/Marlin (Frantar et al.).** Not a separate option: vLLM uses Marlin
  automatically for the AWQ checkpoint.
- **FP8.** Worth benchmarking later. The 4080 supports FP8 in hardware, and our
  requests are dominated by reading the input, which is where FP8 helps most.

---

## The unit file

`/etc/systemd/system/vllm.service`:

```ini
[Unit]
Description=vLLM OpenAI server (Qwen/Qwen2.5-VL-7B-Instruct-AWQ)
After=network-online.target cpu-offline-bad-cores.service
Wants=network-online.target cpu-offline-bad-cores.service

[Service]
User=devbox
Environment=HF_HOME=/opt/vllm/hf-cache
Environment=HF_HUB_OFFLINE=1
Environment=VLLM_USE_FLASHINFER_SAMPLER=0
ExecStart=/opt/vllm/venv/bin/vllm serve Qwen/Qwen2.5-VL-7B-Instruct-AWQ \
  --served-model-name qwen2.5vl:7b \
  --host 0.0.0.0 --port 8000 \
  --max-model-len 4096 \
  --gpu-memory-utilization 0.85 \
  --max-num-seqs 16 \
  --limit-mm-per-prompt '{"image":1}' \
  --mm-processor-kwargs '{"max_pixels":1003520}' \
  --max-logprobs 20
Restart=on-failure
RestartSec=10
TimeoutStartSec=900

[Install]
WantedBy=multi-user.target
```

Why each setting is there:

| Setting | Reason |
|---|---|
| `--served-model-name qwen2.5vl:7b` | Same name the app used with Ollama, so the model setting did not change. |
| `--max-model-len 4096` | An image is ≤1280 tokens, the prompt is ~900 and the reply ≤512. A longer context would only waste KV-cache memory. |
| `--gpu-memory-utilization 0.85` | Leaves ~2.5 GB of GPU memory free. The KV cache holds ~106k tokens, room for ~26 requests of 4096 tokens at once. |
| `--max-num-seqs 16` | Maximum number of requests processed at the same time. |
| `max_pixels: 1003520` | Caps an image at 1280 × 28 × 28 pixels, i.e. ≤1280 tokens. A tall sliver gets shrunk by the server instead of overflowing the context. |
| `--max-logprobs 20` | The client asks for `top_logprobs: 8`, and confidence depends on it. |
| `HF_HUB_OFFLINE=1` | Boots from the local cache and never reaches out to Hugging Face. |
| `VLLM_USE_FLASHINFER_SAMPLER=0` | FlashInfer's sampler compiles GPU code at startup and needs `nvcc`, which is not installed. PyTorch's sampler is equivalent at temperature 0. |

---

## How the app talks to it

`services/vision/client.ts` is the only module that talks to the server:

- **Classify:** `POST /v1/chat/completions` with one user message holding the
  image as a `data:image/jpeg;base64,…` URL plus the prompt. It sends
  `temperature: 0`, `max_tokens: 512`, `logprobs: true` and `top_logprobs: 8`.
- **Reply:** the text is in `choices[0].message.content`, and it is sometimes
  wrapped in ```` ```json ```` fences, which `parse.ts` strips. The per-token
  logprobs are in `choices[0].logprobs.content[]`, in the
  `{token, logprob, top_logprobs}` shape that `logprobs.ts` already reads.
- **Probe** (the Settings "Test" button): `GET /v1/models`, which returns
  `data[].id`.

Configuration lives in the `VISION` block of `lib/constants.ts` and can be
overridden with environment variables:

```
VISION_URL=http://127.0.0.1:8000            # on the box itself
VISION_FALLBACK_URL=http://10.0.0.1:8000
VISION_MODEL=qwen2.5vl:7b
```

> Settings saved in the app (the database row) override the env. If a job
> still hits port 11434, fix the URL on the Settings page.

**Confidence recalibration.** This model build (AWQ) is not bit-identical to
Ollama's GGUF build, so the logprob distribution differs. The 0.75 review
threshold was measured under Ollama and should be re-checked over a full
brochure.

---

## Operating it

```bash
ssh devbox

systemctl status vllm                        # state
sudo journalctl -u vllm -f                   # live logs
sudo systemctl restart vllm                  # ~45 s until it serves again
curl -s localhost:8000/v1/models             # is it serving?
nvidia-smi                                   # ~14 GB used while running
```

A quick smoke test from any machine on the LAN:

```bash
curl -s http://10.0.0.1:8000/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen2.5vl:7b","messages":[{"role":"user","content":"Say ok"}],"max_tokens":5}'
```

### Upgrading vLLM

```bash
sudo systemctl stop vllm
VIRTUAL_ENV=/opt/vllm/venv ~/.local/bin/uv pip install --upgrade vllm
sudo systemctl start vllm && sudo journalctl -u vllm -f
```

Pin a version (`vllm==X.Y.Z`) if an upgrade misbehaves. Version 0.30.0 is
the one tested here.

### Going back to Ollama

Ollama is still installed, just disabled. The two cannot share the GPU, and
the app's client now speaks vLLM's API, so going back needs a code change too:

```bash
sudo systemctl disable --now vllm
sudo systemctl enable --now ollama
# and revert services/vision/client.ts + the VISION block to /api/generate on :11434
```

---

## The CPU fault

**The box's i9-14900K is degraded.** This is the known Intel 13th/14th-gen
instability. It showed up first as vLLM "crashing", but vLLM was not the cause.

### Evidence

- On 2026-09-24, **22 unrelated programs crashed** in one boot: apt, pip,
  Postgres (six times), llama-server, Python, node. Almost every crash was
  logged as `likely on CPU 10 (core 20)`.
- vLLM failed at startup with a segfault, a core dump and a `MemoryError`, each
  in a different place inside PyTorch's operation catalogue. The same crash
  reproduced with plain PyTorch and no vLLM, and only some of the time (it
  failed once, then passed five times in a row). Random crashes that move
  around like this point to hardware, not software.
- CPUs 10–11 and 8–9 are the two 6.0 GHz "boost" cores, which are the ones
  that degrade on this chip.
- No GPU errors, no out-of-memory kills, and no machine-check events. RAM runs
  at 4800 MT/s, not overclocked.

### The workaround

`/etc/systemd/system/cpu-offline-bad-cores.service` takes **CPUs 8–11
offline** at every boot, before `vllm` and `postgresql` start. The box runs on
28 of its 32 threads. With those cores offline, the crash test passed 20 times
out of 20, and vLLM started and served cleanly.

```bash
cat /sys/devices/system/cpu/offline        # should print 8-11
sudo systemctl disable --now cpu-offline-bad-cores   # brings them back online
```

### The real fix, still open

1. **Update the MSI BIOS.** The current version is M.70 from September 2024,
   with microcode `0x133`. The update brings Intel's latest microcode, which
   stops further degradation. It does not repair a chip that has already
   degraded.
2. **Consider a warranty return.** Intel extended the warranty on affected
   13th/14th-gen chips.
3. **Check the Postgres data on this box.** Postgres segfaulted six times on
   the bad core before the workaround.

Before blaming software for a random segfault on this box, check:

```bash
sudo journalctl -k | grep -E "segfault|general protection"   # look for "likely on CPU N"
```

---

## Other things we found

- **Tailscale is not installed on the box.** The Tailscale fallback address
  (`10.0.0.3`) is dead, and the box is reachable only from the office LAN.
  Reinstalling it needs a browser login.
- **The earlier "outage" was a human.** At 18:09 on 2026-09-24 the logs show
  `Power key pressed` four times, followed by a clean power-off. If the box
  needs to stay up for batch runs, label it, or set the power button to "do
  nothing" in GNOME's Power settings.

---

## Next steps

- [ ] Point the deployed app at vLLM: set `VISION_URL=http://127.0.0.1:8000` in the box's `.env`, update any saved Settings row, and restart the UI and workers.
- [ ] Classify figures in parallel in `services/jobs/extract.ts` using `vlmConcurrency`, and raise `CONCURRENCY.vlmMax` above 3.
- [ ] Re-check the 0.75 confidence threshold against vLLM's logprob distribution.
- [ ] Update the BIOS/microcode, then decide whether CPUs 8–11 can come back.
- [ ] Optional: benchmark FP8 against AWQ.
