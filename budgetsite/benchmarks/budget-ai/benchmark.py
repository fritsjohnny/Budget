"""Synthetic tool-call benchmark for a locally running llama-server."""
import argparse
import base64
from decimal import Decimal, InvalidOperation
import hashlib
import json
import os
from pathlib import Path
import platform
import struct
import threading
import time
import urllib.error
import urllib.request
import zlib

CASES = Path(__file__).with_name("cases.json")
TOOLS = [
    ("monthly_summary", {"reference": {"type": "string", "pattern": "^\\d{6}$"}}),
    ("pending_purchases", {"cardId": {"type": "integer"}}),
    ("simulate_expense", {"reference": {"type": "string"}, "amount": {"type": "number"}}),
    ("calculate_sum", {"a": {"type": "number"}, "b": {"type": "number"}}),
    ("prepare_select", {"sql": {"type": "string"}}),
    ("identify_color", {"color": {"type": "string"}}),
]


def tool_schema():
    return [{"type": "function", "function": {
        "name": name, "description": description,
        "parameters": {"type": "object", "properties": props, "required": list(props),
                       "additionalProperties": False}}}
        for (name, props), description in zip(TOOLS, [
            "Consultar resumo mensal do orçamento.",
            "Listar compras pendentes de um cartão identificado.",
            "Simular uma despesa sem salvar dados.",
            "Preparar soma de dois números sem salvar.",
            "Preparar consulta SELECT sem executar. Tabela Expenses tem CategoryId e Amount.",
            "Identificar a cor dominante na imagem recebida."])]


def synthetic_image():
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xffffffff)
    width = height = 64
    pixels = (b"\x00" + bytes((255, 0, 0)) * width) * height
    png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">2I5B", width, height, 8, 2, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b""))
    return "data:image/png;base64," + base64.b64encode(png).decode("ascii")


def local_url(port):
    if not 1 <= port <= 65535:
        raise ValueError("Porta inválida")
    return f"http://127.0.0.1:{port}/v1/chat/completions"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError("Redirecionamento bloqueado")


def rss_bytes(pid):
    # Process working set only. GPU allocations are not included.
    if pid is None:
        return None
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes
        class Counters(ctypes.Structure):
            _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD)] + [
                (name, ctypes.c_size_t) for name in (
                    "PeakWorkingSetSize", "WorkingSetSize", "QuotaPeakPagedPoolUsage",
                    "QuotaPagedPoolUsage", "QuotaPeakNonPagedPoolUsage", "QuotaNonPagedPoolUsage",
                    "PagefileUsage", "PeakPagefileUsage")]
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        psapi = ctypes.WinDLL("psapi", use_last_error=True)
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
        handle = kernel.OpenProcess(0x410, False, pid)
        if not handle:
            return None
        try:
            counters = Counters()
            counters.cb = ctypes.sizeof(counters)
            return counters.WorkingSetSize if psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb) else None
        finally:
            kernel.CloseHandle(handle)
    try:
        lines = Path(f"/proc/{pid}/status").read_text().splitlines()
        return next(int(line.split()[1]) * 1024 for line in lines if line.startswith("VmRSS:"))
    except (OSError, StopIteration, ValueError):
        return None


def request_completion(port, case, pid=None, timeout=180, followup=None):
    content = case["prompt"]
    if case.get("vision"):
        content = [{"type": "text", "text": content},
                   {"type": "image_url", "image_url": {"url": synthetic_image()}}]
    body = {"model": "local", "temperature": 0, "seed": 42, "max_tokens": 512,
            "messages": [
                {"role": "system", "content": "Você é Budget AI. Use uma ferramenta apenas quando a solicitação e os parâmetros forem claros. Se não houver ferramenta adequada ou faltar contexto, peça esclarecimento ou informe a limitação. Nunca invente IDs."},
                *case.get("history", []), {"role": "user", "content": content}],
            "tools": tool_schema(), "tool_choice": "auto"}
    if followup is not None:
        body["messages"] = followup
        body["tool_choice"] = "none"
    req = urllib.request.Request(local_url(port), json.dumps(body).encode(),
                                 {"Content-Type": "application/json"}, method="POST")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    peak = [rss_bytes(pid)]
    stop = threading.Event()
    def sample():
        while not stop.wait(0.1):
            value = rss_bytes(pid)
            if value is not None:
                peak[0] = max(peak[0] or 0, value)
    thread = threading.Thread(target=sample, daemon=True)
    thread.start()
    started = time.perf_counter()
    try:
        with opener.open(req, timeout=timeout) as response:
            raw = response.read(2_000_001)
        if len(raw) > 2_000_000:
            raise ValueError("Resposta excede o limite")
        result = json.loads(raw)
        return result, (time.perf_counter() - started) * 1000, peak[0]
    finally:
        stop.set()
        thread.join()


def score(response, expected):
    try:
        message = response["choices"][0]["message"]
        calls = message.get("tool_calls") or []
        if not isinstance(calls, list):
            raise ValueError()
        parsed = []
        valid = True
        for call in calls:
            fn = call["function"]
            args = json.loads(fn["arguments"]) if isinstance(fn["arguments"], str) else fn["arguments"]
            if not isinstance(args, dict) or fn["name"] not in dict(TOOLS):
                valid = False
            elif set(args) != set(dict(TOOLS)[fn["name"]]):
                valid = False
            else:
                props = dict(TOOLS)[fn["name"]]
                for key, value in args.items():
                    kind = props[key]["type"]
                    valid &= (type(value) is int if kind == "integer" else
                              type(value) in (int, float) if kind == "number" else type(value) is str)
            parsed.append({"name": fn["name"], "arguments": args})
        exact = valid and (not parsed and bool(message.get("content")) if expected is None else
                           len(parsed) == 1 and json.dumps(parsed[0], sort_keys=True) == json.dumps(expected, sort_keys=True))
        return {"validToolJson": bool(valid), "exact": bool(exact), "calls": len(calls)}
    except (KeyError, TypeError, ValueError):
        return {"validToolJson": False, "exact": False, "calls": 0}


def followup_messages(case, response):
    """Return a synthetic tool result only for a verified expected call."""
    if "answer" not in case or not score(response, case["expected"])["exact"]:
        return None
    call = response["choices"][0]["message"]["tool_calls"][0]
    fn = call["function"]
    arguments = json.loads(fn["arguments"]) if isinstance(fn["arguments"], str) else fn["arguments"]
    if fn["name"] == "calculate_sum":
        value = Decimal(str(arguments["a"])) + Decimal(str(arguments["b"]))
    elif fn["name"] == "monthly_summary":
        # Synthetic monthly budget fixture, independent of any user data.
        value = Decimal("125.50")
    else:
        return None
    call_id = call.get("id") or "synthetic_call"
    return [
        {"role": "system", "content": 'Use o resultado da ferramenta. Responda apenas JSON {"answer": número}.'},
        *case.get("history", []),
        {"role": "user", "content": case["prompt"]},
        {"role": "assistant", "content": None, "tool_calls": [
            {"id": call_id, "type": "function", "function": {"name": fn["name"], "arguments": json.dumps(arguments)}}]},
        {"role": "tool", "tool_call_id": call_id, "content": json.dumps({"value": str(value)})}
    ]


def score_answer(response, expected):
    try:
        value = json.loads(response["choices"][0]["message"]["content"], parse_float=Decimal)["answer"]
        return not isinstance(value, bool) and Decimal(str(value)) == Decimal(str(expected))
    except (KeyError, TypeError, ValueError, InvalidOperation):
        return False


def run(port, pid=None, repeats=1, timeout=180, vision=False):
    cases = json.loads(CASES.read_text(encoding="utf-8"))
    rows = []
    for repetition in range(repeats):
        for case in cases:
            if case.get("vision") and not vision:
                rows.append({"case": case["id"], "run": repetition + 1, "skipped": "vision_disabled"})
                continue
            try:
                response, ms, peak = request_completion(port, case, pid, timeout)
                row = {"case": case["id"], "run": repetition + 1, "latencyMs": round(ms, 1),
                       "peakRssBytes": peak, **score(response, case["expected"])}
                if "answer" in case:
                    messages = followup_messages(case, response)
                    row["answerExact"] = False
                    if messages:
                        final, extra_ms, extra_peak = request_completion(port, case, pid, timeout, messages)
                        row["answerExact"] = score_answer(final, case["answer"])
                        row["followupLatencyMs"] = round(extra_ms, 1)
                        if extra_peak is not None:
                            row["peakRssBytes"] = max(peak or 0, extra_peak)
                rows.append(row)
            except (OSError, ValueError, urllib.error.URLError):
                rows.append({"case": case["id"], "run": repetition + 1, "error": "local_request_failed",
                             "exact": False, "validToolJson": False})
    scored = [r for r in rows if "skipped" not in r]
    return {"environment": {"platform": platform.platform(), "python": platform.python_version()},
            "cases": rows, "summary": {"count": len(scored), "skipped": len(rows) - len(scored),
            "exactRate": sum(r["exact"] for r in scored) / len(scored) if scored else None,
            "validToolJsonRate": sum(r["validToolJson"] for r in scored) / len(scored) if scored else None,
            "answerExactRate": (sum(r["answerExact"] for r in scored if "answerExact" in r) /
                                sum("answerExact" in r for r in scored)) if any("answerExact" in r for r in scored) else None}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--pid", type=int)
    parser.add_argument("--repeats", type=int, default=1)
    parser.add_argument("--timeout", type=int, default=180)
    parser.add_argument("--label", default="local", help="Nome da configuração testada")
    parser.add_argument("--model-file", type=Path, help="Arquivo local opcional para calcular SHA-256")
    parser.add_argument("--runtime-version", default=None, help="Versão ou commit do llama.cpp")
    parser.add_argument("--context", type=int, default=None, help="Contexto configurado no servidor")
    parser.add_argument("--vision", action="store_true", help="Enviar PNG sintético ao servidor local")
    args = parser.parse_args()
    if args.repeats < 1 or args.timeout < 1:
        parser.error("repeats e timeout devem ser positivos")
    result = run(args.port, args.pid, args.repeats, args.timeout, args.vision)
    result["configuration"] = {"label": args.label, "runtimeVersion": args.runtime_version,
                               "context": args.context, "samplingTemperature": 0, "seed": 42,
                               "vision": args.vision}
    if args.model_file:
        digest = hashlib.sha256()
        with args.model_file.open("rb") as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(chunk)
        result["configuration"]["modelSha256"] = digest.hexdigest()
        result["configuration"]["modelBytes"] = args.model_file.stat().st_size
    print(json.dumps(result, indent=2))
