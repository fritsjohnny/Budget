import base64
import json
import io
import sqlite3
import struct
import unittest
from unittest.mock import patch

import harmonized as h
from receipt_fixture import receipt_data_uri


class HarmonizedTests(unittest.TestCase):
    def test_protocols_have_same_cases_and_exact_scores(self):
        for protocol in ("tools", "json"):
            rows = []
            for case in h.cases():
                call = case["call"]
                if protocol == "json":
                    response = {"content": json.dumps(call or {"clarification": True})}
                elif call:
                    response = {"tool_calls": [{"function": {"name": call["name"],
                        "arguments": json.dumps(call["arguments"])}}]}
                else:
                    response = {"content": '{"clarification":true}'}
                rows.append({"id": case["id"], "response": response})
            self.assertEqual(h.evaluate(protocol, rows, "call")["exactRate"], 1)
            followups = h.export(protocol, "followup", rows)
            self.assertEqual({r["id"] for r in followups}, {"month", "multi", "sql", "sql_parameter"})
            answers = [{"id": c["id"], "response": {"content": json.dumps(c["answer"])}}
                       for c in h.cases() if "answer" in c]
            self.assertEqual(h.evaluate(protocol, answers, "followup")["exactRate"], 1)

    def test_sql_executes_real_readonly_fixture(self):
        self.assertEqual(h.execute_read("SELECT SUM(Amount) AS total FROM Expenses WHERE CategoryId = ?", [2]),
                         [{"total": 7.5}])
        self.assertEqual(h.execute_read("SELECT CategoryId, SUM(Amount) AS total FROM Expenses GROUP BY CategoryId ORDER BY CategoryId", []),
                         [{"CategoryId": 1, "total": 30}, {"CategoryId": 2, "total": 7.5}])
        for sql in ("DELETE FROM Expenses", "SELECT * FROM sqlite_master",
                    "SELECT load_extension('x')", "SELECT * FROM Expenses; DELETE FROM Expenses",
                    "SELECT * FROM pragma_table_info('Expenses')", "ATTACH DATABASE 'x' AS y"):
            with self.assertRaises((ValueError, sqlite3.DatabaseError)):
                h.execute_read(sql, [])

    def test_invalid_or_inexact_outputs(self):
        case = h.cases()[0]
        self.assertFalse(h.score_call(case, {"content": '{"name":"monthly_summary","arguments":{"reference":"202704"}}'}, "json")["exact"])
        for value in ('{"clarification":true,"clarification":true}', '{"name":"pending_purchases","arguments":{"cardId":true}}',
                      '{"name":"simulate_expense","arguments":{"reference":"202704","amount":NaN}}'):
            self.assertFalse(h.score_call(case, {"content": value}, "json")["valid"])
        self.assertFalse(h.score_answer(case, {"content": '{"answer":125.49}'}))
        self.assertFalse(h.score_answer(case, {"content": '{"answer":true}'}))
        self.assertTrue(h.score_answer(case, {"content": '{"answer":125.50}'}))
        with self.assertRaises(ValueError):
            h.evaluate("json", [{"id": "month", "response": {}}, {"id": "month", "response": {}}], "call")

    def test_receipts_are_distinct_png_and_exported_only_for_vision(self):
        normal, ambiguous = receipt_data_uri(), receipt_data_uri(True)
        self.assertNotEqual(normal, ambiguous)
        png = base64.b64decode(normal.split(",")[1])
        self.assertEqual(png[:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual(struct.unpack(">II", png[16:24]), (440, 220))
        vision = [r for r in h.export("json", "call") if r["id"] == "receipt"][0]
        self.assertEqual(vision["request"]["messages"][-1]["content"][1]["image_url"]["url"], normal)

    def test_followup_requires_correct_call(self):
        rows = [{"id": "month", "response": {"content": '{"clarification":true}'}}]
        self.assertEqual(h.export("json", "followup", rows), [])
        self.assertFalse(h.evaluate("json", [], "call")["exactRate"])

    def test_local_runner_both_protocols(self):
        by_prompt = {c["prompt"]: c for c in h.cases()}

        class Opener:
            def __init__(self, protocol):
                self.protocol = protocol

            def open(self, request, timeout):
                body = json.loads(request.data)
                messages = body["messages"]
                user = next(m["content"] for m in messages if m["role"] == "user" and
                            (isinstance(m["content"], list) or m["content"] in by_prompt))
                prompt = user[0]["text"] if isinstance(user, list) else user
                case = by_prompt[prompt]
                followup = len(messages) > 2 and any(
                    m["role"] == "tool" or str(m.get("content", "")).startswith("Resultado da ferramenta:")
                    for m in messages)
                if followup:
                    message = {"content": json.dumps(case["answer"])}
                elif self.protocol == "json":
                    message = {"content": json.dumps(case["call"] or {"clarification": True})}
                elif case["call"]:
                    call = case["call"]
                    message = {"tool_calls": [{"function": {"name": call["name"],
                        "arguments": json.dumps(call["arguments"])}}]}
                else:
                    message = {"content": '{"clarification":true}'}
                return io.BytesIO(json.dumps({"choices": [{"message": message}]}).encode())

        for protocol in ("json", "tools"):
            with patch.object(h.urllib.request, "build_opener", return_value=Opener(protocol)):
                result = h.run_local(8080, protocol, vision=True)
            self.assertEqual(result["calls"]["exactRate"], 1)
            self.assertEqual(result["answers"]["exactRate"], 1)


if __name__ == "__main__":
    unittest.main()
