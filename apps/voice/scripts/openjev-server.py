#!/usr/bin/env python3
"""Optional local OpenJev / Laya System-1 companion HTTP server for Arbio Station.

Exposes wire-compatible endpoints for `packages/triage` (`backend: 'systemone-http'`):
  - GET  /health
  - POST /v1/systemone

Examples:
  python scripts/openjev-server.py --mock --port 8091
  python scripts/openjev-server.py --model convaiinnovations/laya-multilingual --port 8091
  python scripts/openjev-server.py --model alanhuangya/OpenJev-1.7B --port 8091
"""

from __future__ import annotations

import argparse
import json
import os
import re
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any


class SystemOneEngine:
    def __init__(self, model_name: str, mock: bool = False) -> None:
        self.model_name = model_name
        self.mock = mock
        self._tokenizer = None
        self._model = None
        if not mock:
            self._load_transformers_model()

    def _load_transformers_model(self) -> None:
        import torch  # type: ignore[import-not-found]
        from transformers import AutoModelForCausalLM, AutoTokenizer  # type: ignore[import-not-found]

        self._tokenizer = AutoTokenizer.from_pretrained(self.model_name)
        dtype = torch.float16 if torch.cuda.is_available() else torch.float32
        self._model = AutoModelForCausalLM.from_pretrained(
            self.model_name,
            torch_dtype=dtype,
            device_map="auto" if torch.cuda.is_available() else None,
        )
        self._model.eval()

    def evaluate_query(self, query: dict[str, Any]) -> dict[str, Any]:
        qid = str(query.get("id", "q"))
        kind = str(query.get("kind", "noul"))
        question = str(query.get("question", ""))
        context = str(query.get("context", ""))
        options = query.get("options") or []

        if self.mock:
            return self._evaluate_mock(qid, kind, question, context, options)
        return self._evaluate_transformers(qid, kind, question, context, options)

    def _evaluate_mock(
        self, qid: str, kind: str, question: str, context: str, options: list[str]
    ) -> dict[str, Any]:
        lower = f"{question}\n{context}".lower()
        if kind == "choice":
            best = options[0] if options else "other"
            best_score = -1
            for opt in options:
                tokens = [t for t in re.split(r"[^a-z0-9]+", opt.lower()) if len(t) >= 2]
                score = sum(1 for t in tokens if t in lower)
                if score > best_score:
                    best_score = score
                    best = opt
            conf = 0.85 if best_score > 0 else 0.68
            return {"id": qid, "value": best, "confidence": conf, "rationale": "mock-smoke"}

        if kind == "score":
            urgent = bool(re.search(r"\b(urgent|emergency|broken|freezing|leak|locked out)\b", lower))
            return {"id": qid, "value": 0.85 if urgent else 0.35, "confidence": 0.82, "rationale": "mock-smoke"}

        # noul (boolean)
        if qid == "modifier.building-full-no-relocation":
            val = "buildingfullnorelocation=true" in lower
            return {"id": qid, "value": val, "confidence": 0.96, "rationale": "mock-meta"}
        yes = bool(re.search(r"\b(true|yes|urgent|broken|leak|baby|toddler|cold|freezing|bed\s*bug)\b", lower))
        return {"id": qid, "value": yes, "confidence": 0.78, "rationale": "mock-smoke"}

    def _evaluate_transformers(
        self, qid: str, kind: str, question: str, context: str, options: list[str]
    ) -> dict[str, Any]:
        if self._tokenizer is None or self._model is None:
            raise RuntimeError(
                "Transformers model and tokenizer must be loaded before calling _evaluate_transformers"
            )
        import torch  # type: ignore[import-not-found]

        spec = (
            f"Choose ONE exact option from {json.dumps(options)}."
            if kind == "choice"
            else "Return a float between 0.0 and 1.0."
            if kind == "score"
            else "Return JSON boolean true or false."
        )
        prompt = (
            "System-1 classifier. Reply ONLY with compact JSON: "
            '{"value": ..., "confidence": 0.0-1.0, "rationale": "short"}.\n'
            f"Rule: {spec}\nQuestion: {question}\nContext:\n{context[:2400]}\nJSON:"
        )
        inputs = self._tokenizer(prompt, return_tensors="pt")
        if hasattr(self._model, "device"):
            inputs = {k: v.to(self._model.device) for k, v in inputs.items()}
        with torch.no_grad():
            output = self._model.generate(
                **inputs,
                max_new_tokens=64,
                do_sample=False,
                pad_token_id=self._tokenizer.eos_token_id,
            )
        decoded = self._tokenizer.decode(
            output[0][inputs["input_ids"].shape[1] :], skip_special_tokens=True
        ).strip()
        match = re.search(r"\{[\s\S]*?\}", decoded)
        if match:
            try:
                parsed = json.loads(match.group(0))
                return {
                    "id": qid,
                    "value": parsed.get("value"),
                    "confidence": float(parsed.get("confidence", 0.8)),
                    "rationale": str(parsed.get("rationale", "transformers"))[:160],
                }
            except Exception:
                pass
        return self._evaluate_mock(qid, kind, question, context, options)


def handle_systemone_request(engine: SystemOneEngine, payload: dict[str, Any]) -> dict[str, Any]:
    started = time.perf_counter()
    raw_queries = payload.get("queries")
    if isinstance(raw_queries, list):
        queries = [q for q in raw_queries if isinstance(q, dict)]
    elif isinstance(payload.get("kind"), str):
        queries = [payload]
    else:
        queries = []

    decisions = [engine.evaluate_query(q) for q in queries]
    latency_ms = round((time.perf_counter() - started) * 1000.0, 2)
    return {
        "engine": "openjev-http",
        "model": engine.model_name,
        "mode": "mock" if engine.mock else "transformers",
        "live": not engine.mock,
        "latencyMs": latency_ms,
        "decisions": decisions,
    }


def run_stdlib_server(engine: SystemOneEngine, host: str, port: int, api_key: str | None) -> None:
    class Handler(BaseHTTPRequestHandler):
        def _send_json(self, status: int, body: dict[str, Any]) -> None:
            encoded = json.dumps(body).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

        def _check_auth(self) -> bool:
            if not api_key:
                return True
            header = self.headers.get("Authorization", "")
            return header == f"Bearer {api_key}"

        def do_GET(self) -> None:  # noqa: N802
            if self.path.rstrip("/") == "/health":
                self._send_json(
                    200,
                    {
                        "status": "ok",
                        "engine": "openjev-http",
                        "model": engine.model_name,
                        "mode": "mock" if engine.mock else "transformers",
                        "ready": True,
                    },
                )
                return
            self._send_json(404, {"error": "not_found"})

        def do_POST(self) -> None:  # noqa: N802
            if self.path.rstrip("/") != "/v1/systemone":
                self._send_json(404, {"error": "not_found"})
                return
            if not self._check_auth():
                self._send_json(401, {"error": "unauthorized"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length).decode("utf-8")
                payload = json.loads(raw) if raw else {}
            except Exception:
                self._send_json(400, {"error": "invalid_json"})
                return
            self._send_json(200, handle_systemone_request(engine, payload))

        def log_message(self, format: str, *args: Any) -> None:
            return

    server = ThreadingHTTPServer((host, port), Handler)
    print(f"[openjev-server] Listening on http://{host}:{port} (model={engine.model_name}, mock={engine.mock})")
    server.serve_forever()


def main() -> None:
    parser = argparse.ArgumentParser(description="Local OpenJev / Laya System-1 HTTP Server")
    parser.add_argument("--model", default="convaiinnovations/laya-multilingual", help="Hugging Face model ID")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host")
    parser.add_argument("--port", type=int, default=8091, help="Bind port")
    parser.add_argument("--api-key", default=os.environ.get("SYSTEM_ONE_API_KEY"), help="Optional bearer key")
    parser.add_argument("--mock", action="store_true", help="Fast smoke mode without downloading model weights")
    args = parser.parse_args()

    engine = SystemOneEngine(model_name=args.model, mock=args.mock)

    try:
        import uvicorn  # type: ignore[import-not-found]
        from fastapi import FastAPI, Header, HTTPException, Request  # type: ignore[import-not-found]

        app = FastAPI(title="Arbio OpenJev / Laya System-1 Server")

        @app.get("/health")
        def health() -> dict[str, Any]:
            return {
                "status": "ok",
                "engine": "openjev-http",
                "model": engine.model_name,
                "mode": "mock" if engine.mock else "transformers",
                "ready": True,
            }

        @app.post("/v1/systemone")
        async def systemone(request: Request, authorization: str | None = Header(default=None)) -> dict[str, Any]:
            if args.api_key and authorization != f"Bearer {args.api_key}":
                raise HTTPException(status_code=401, detail="unauthorized")
            payload = await request.json()
            return handle_systemone_request(engine, payload if isinstance(payload, dict) else {})

        uvicorn.run(app, host=args.host, port=args.port, log_level="warning")
    except ImportError:
        run_stdlib_server(engine, args.host, args.port, args.api_key)


if __name__ == "__main__":
    main()
