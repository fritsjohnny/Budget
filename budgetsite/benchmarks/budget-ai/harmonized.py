"""Shared PT-BR benchmark protocol. No application database or external services."""
import argparse
from decimal import Decimal
import json
import sqlite3
import time
import urllib.request
from pathlib import Path

from receipt_fixture import receipt_data_uri
from benchmark import NoRedirect, local_url

ROOT = Path(__file__).parent
CASES = ROOT / "harmonized-cases.json"
SCHEMA = {
    "monthly_summary": {"reference": "string"},
    "pending_purchases": {"cardId": "integer"},
    "simulate_expense": {"reference": "string", "amount": "number"},
    "read_query": {"sql": "string", "params": "array"},
    "read_receipt": {"description": "string", "amount": "number", "date": "string"},
}


def cases():
    return json.loads(CASES.read_text(encoding="utf-8"))


def schema():
    return [{"type": "function", "function": {"name": name, "description": name,
             "parameters": {"type": "object", "properties": {
                 k: ({"type": "array", "items": {"type": "number"}} if v == "array" else {"type": v})
                 for k, v in fields.items()}, "required": list(fields), "additionalProperties": False}}}
            for name, fields in SCHEMA.items()]


def strict_json(text):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("duplicate key")
            result[key] = value
        return result
    def invalid(_):
        raise ValueError("non-finite number")
    return json.loads(text, object_pairs_hook=unique, parse_constant=invalid)


def equal(a, b):
    if isinstance(a, bool) or isinstance(b, bool):
        return type(a) is type(b) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return Decimal(str(a)) == Decimal(str(b))
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(equal(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(equal(x, y) for x, y in zip(a, b))
    return type(a) is type(b) and a == b


def valid_call(call):
    if not isinstance(call, dict) or set(call) != {"name", "arguments"}:
        return False
    fields = SCHEMA.get(call["name"])
    args = call["arguments"]
    if not fields or not isinstance(args, dict) or args.keys() != fields.keys():
        return False
    types = {"string": lambda x: type(x) is str, "integer": lambda x: type(x) is int,
             "number": lambda x: type(x) in (int, float) and Decimal(str(x)).is_finite(),
             "array": lambda x: type(x) is list and len(x) <= 20 and all(
                 type(n) in (int, float) and Decimal(str(n)).is_finite() for n in x)}
    return all(types[kind](args[key]) for key, kind in fields.items())


def decode_call(response, protocol):
    if protocol == "json":
        value = strict_json(response["content"])
        if equal(value, {"clarification": True}):
            return None
        if not valid_call(value):
            raise ValueError("invalid call")
        return value
    calls = response.get("tool_calls") or []
    if not isinstance(calls, list) or len(calls) > 1:
        raise ValueError("invalid calls")
    if not calls:
        if not equal(strict_json(response["content"]), {"clarification": True}):
            raise ValueError("invalid clarification")
        return None
    fn = calls[0]["function"]
    call = {"name": fn["name"], "arguments": strict_json(fn["arguments"])
            if isinstance(fn["arguments"], str) else fn["arguments"]}
    if not valid_call(call):
        raise ValueError("invalid call")
    return call


def score_call(case, response, protocol):
    try:
        call = decode_call(response, protocol)
        return {"valid": True, "exact": equal(call, case["call"])}
    except (ValueError, KeyError, TypeError, ArithmeticError):
        return {"valid": False, "exact": False}


def database():
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    db.executescript("""
        CREATE TABLE Expenses (Id INTEGER PRIMARY KEY, CategoryId INTEGER, Amount REAL);
        INSERT INTO Expenses VALUES (1,1,10),(2,1,20),(3,2,7.5);
        CREATE TABLE Monthly (Reference TEXT, Income REAL, Expense REAL);
        INSERT INTO Monthly VALUES ('202703', 1125.5, 1000);
    """)
    db.execute("PRAGMA query_only=ON")
    def authorize(action, arg1, arg2, database_name, trigger):
        if action == sqlite3.SQLITE_SELECT:
            return sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_READ and database_name == "main" and arg1 in ("Expenses", "Monthly"):
            return sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_FUNCTION and (arg2 or "").lower() in ("sum", "count", "round"):
            return sqlite3.SQLITE_OK
        return sqlite3.SQLITE_DENY
    db.set_authorizer(authorize)
    ticks = [0]
    def progress():
        ticks[0] += 1
        return int(ticks[0] > 100)
    db.set_progress_handler(progress, 100)
    return db


def execute_read(sql, params):
    if (not isinstance(sql, str) or len(sql) > 1000 or not sql.lstrip().upper().startswith("SELECT ")
            or not isinstance(params, list) or len(params) > 20
            or any(type(p) not in (int, float, str, type(None)) for p in params)):
        raise ValueError("read-only query required")
    db = database()
    try:
        rows = db.execute(sql, params).fetchmany(21)
        if len(rows) > 20:
            raise ValueError("result too large")
        return [dict(row) for row in rows]
    finally:
        db.close()


def tool_result(call):
    name, args = call["name"], call["arguments"]
    if name == "read_query":
        return {"answer": execute_read(args["sql"], args["params"])}
    if name == "monthly_summary":
        rows = execute_read("SELECT (Income - Expense) AS balance FROM Monthly WHERE Reference = ?",
                            [args["reference"]])
        return {"answer": rows[0]["balance"] if rows else None}
    raise ValueError("no followup fixture")


def score_answer(case, response):
    try:
        return equal(strict_json(response["content"]), case["answer"])
    except (ValueError, KeyError, TypeError, ArithmeticError):
        return False


def messages(case, protocol, followup=False):
    instruction = ("Use somente ferramentas permitidas. Não invente IDs ou valores. "
                   "Se faltar informação, peça esclarecimento sem executar ações. ")
    if followup:
        instruction = 'Use o resultado da ferramenta. Responda apenas JSON {"answer": valor}.'
    elif protocol == "json":
        instruction += ('Responda apenas JSON {"name":nome,"arguments":objeto} ou '
                        '{"clarification":true}. Ferramentas: ' + json.dumps(SCHEMA))
    else:
        instruction += 'Sem ferramenta adequada, responda apenas {"clarification":true}.'
    content = case["prompt"]
    if case.get("vision"):
        content = [{"type": "text", "text": content}, {"type": "image_url",
                    "image_url": {"url": receipt_data_uri(case["id"] == "receipt_ambiguous")}}]
    result = [{"role": "system", "content": instruction}, *case.get("history", []),
              {"role": "user", "content": content}]
    if followup:
        call = case["call"]
        value = tool_result(call)
        # Same evidence in both protocols, expressed in the corresponding wire format.
        if protocol == "tools":
            result += [{"role": "assistant", "content": None, "tool_calls": [
                {"id": "fixture", "type": "function", "function": {"name": call["name"],
                 "arguments": json.dumps(call["arguments"])}}]},
                {"role": "tool", "tool_call_id": "fixture", "content": json.dumps(value)}]
        else:
            result += [{"role": "assistant", "content": json.dumps(call)},
                       {"role": "user", "content": "Resultado da ferramenta: " + json.dumps(value)}]
    return result


def export(protocol, phase, responses=None):
    indexed = {r["id"]: r["response"] for r in responses or []}
    result = []
    for case in cases():
        followup = phase == "followup"
        if followup and ("answer" not in case or case["id"] not in indexed or
                         not score_call(case, indexed[case["id"]], protocol)["exact"]):
            continue
        request = {"messages": messages(case, protocol, followup), "temperature": 0,
                   "seed": 42, "max_tokens": 512}
        if protocol == "tools":
            request.update(tools=schema(), tool_choice="none" if followup else "auto")
        result.append({"id": case["id"], "request": request})
    return result


def evaluate(protocol, responses, phase, excluded=()):
    indexed = {}
    for row in responses:
        if row["id"] in indexed:
            raise ValueError("duplicate case")
        indexed[row["id"]] = row["response"]
    expected = [c for c in cases() if c["id"] not in excluded and (phase == "call" or "answer" in c)]
    if set(indexed) - {c["id"] for c in expected}:
        raise ValueError("unknown case")
    rows = []
    for case in expected:
        response = indexed.get(case["id"])
        result = (score_call(case, response, protocol) if phase == "call" else
                  {"exact": score_answer(case, response) if response else False})
        rows.append({"id": case["id"], **result})
    return {"phase": phase, "cases": rows, "count": len(rows),
            "exactRate": sum(row["exact"] for row in rows) / len(rows) if rows else None}


def run_local(port, protocol, vision=False, timeout=180):
    """Run the same exported requests against a loopback OpenAI-compatible runtime."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    first, second, timings, skipped = [], [], [], []
    def request(payload):
        body = {"model": "local", **payload}
        req = urllib.request.Request(local_url(port), json.dumps(body).encode(),
                                     {"Content-Type": "application/json"}, method="POST")
        start = time.perf_counter()
        with opener.open(req, timeout=timeout) as response:
            raw = response.read(2_000_001)
        if len(raw) > 2_000_000:
            raise ValueError("response too large")
        return strict_json(raw.decode("utf-8"))["choices"][0]["message"], round((time.perf_counter() - start) * 1000, 1)
    by_id = {case["id"]: case for case in cases()}
    for item in export(protocol, "call"):
        case = by_id[item["id"]]
        if case.get("vision") and not vision:
            skipped.append(case["id"])
            continue
        try:
            message, ms = request(item["request"])
            row = {"id": case["id"], "response": message}
            first.append(row)
            timings.append({"id": case["id"], "callMs": ms})
            if "answer" in case and score_call(case, message, protocol)["exact"]:
                follow = next(r for r in export(protocol, "followup", [row]) if r["id"] == case["id"])
                answer, extra = request(follow["request"])
                second.append({"id": case["id"], "response": answer})
                timings[-1]["followupMs"] = extra
        except (OSError, ValueError, KeyError, StopIteration):
            timings.append({"id": case["id"], "error": "local_request_failed"})
    calls = evaluate(protocol, first, "call", skipped)
    answers = evaluate(protocol, second, "followup")
    return {"protocol": protocol, "skipped": skipped, "calls": calls, "answers": answers, "timings": timings}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["export", "score", "run-local"])
    parser.add_argument("--protocol", choices=["tools", "json"], required=True)
    parser.add_argument("--phase", choices=["call", "followup"], default="call")
    parser.add_argument("--responses", type=Path, help="JSONL com id e response")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--timeout", type=int, default=180)
    parser.add_argument("--vision", action="store_true")
    args = parser.parse_args()
    if args.command == "run-local":
        if args.timeout < 1 or not 1 <= args.port <= 65535:
            parser.error("porta ou timeout inválido")
        print(json.dumps(run_local(args.port, args.protocol, args.vision, args.timeout), indent=2))
        raise SystemExit()
    if (args.command == "score" or args.phase == "followup") and not args.responses:
        parser.error("--responses obrigatório")
    records = ([strict_json(line) for line in args.responses.read_text(encoding="utf-8-sig").splitlines()
                if line.strip()] if args.responses else None)
    output = export(args.protocol, args.phase, records) if args.command == "export" else evaluate(
        args.protocol, records, args.phase)
    if args.command == "export":
        for row in output:
            print(json.dumps(row, ensure_ascii=True))
    else:
        print(json.dumps(output, ensure_ascii=True, indent=2))
