import json
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread
import unittest
import benchmark


class FakeRunner(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path != "/v1/chat/completions" or not body.get("tools"):
            self.send_error(400)
            return
        if body.get("tool_choice") == "none":
            value = json.loads(body["messages"][-1]["content"])["value"]
            data = json.dumps({"choices": [{"message": {"content": json.dumps({"answer": float(value)})}}]}).encode()
            self.send_response(200)
            self.end_headers()
            self.wfile.write(data)
            return
        content = body["messages"][-1]["content"]
        if isinstance(content, list):
            assert content[1]["image_url"]["url"].startswith("data:image/png;base64,")
            content = content[0]["text"]
        case = next(c for c in self.server.cases if c["prompt"] == content)
        expected = case["expected"]
        message = {"content": "Preciso de mais informações."}
        if expected:
            message = {"tool_calls": [{"function": {"name": expected["name"],
                "arguments": json.dumps(expected["arguments"])}}]}
        data = json.dumps({"choices": [{"message": message}]}).encode()
        self.send_response(200)
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


class BenchmarkTests(unittest.TestCase):
    def test_fake_runner(self):
        server = HTTPServer(("127.0.0.1", 0), FakeRunner)
        server.cases = json.loads(benchmark.CASES.read_text(encoding="utf-8"))
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            result = benchmark.run(server.server_port, repeats=2)
            self.assertEqual(result["summary"]["count"], 22)
            self.assertEqual(result["summary"]["skipped"], 2)
            self.assertEqual(result["summary"]["exactRate"], 1)
            self.assertEqual(result["summary"]["validToolJsonRate"], 1)
            self.assertEqual(result["summary"]["answerExactRate"], 1)
            vision = benchmark.run(server.server_port, vision=True)
            self.assertEqual(vision["summary"]["count"], 12)
            self.assertEqual(vision["summary"]["skipped"], 0)
            self.assertEqual(vision["summary"]["exactRate"], 1)
        finally:
            server.shutdown()
            thread.join()
            server.server_close()

    def test_reject_bad_arguments(self):
        result = benchmark.score({"choices": [{"message": {"tool_calls": [
            {"function": {"name": "pending_purchases", "arguments": '{"cardId":true}'}}]}}]},
            {"name": "pending_purchases", "arguments": {"cardId": 42}})
        self.assertFalse(result["validToolJson"])
        self.assertFalse(result["exact"])

    def test_reject_unknown_tool(self):
        result = benchmark.score({"choices": [{"message": {"tool_calls": [
            {"function": {"name": "delete", "arguments": "{}"}}]}}]}, None)
        self.assertFalse(result["validToolJson"])
        self.assertFalse(result["exact"])

    def test_malformed_json(self):
        result = benchmark.score({"choices": [{"message": {"tool_calls": [
            {"function": {"name": "monthly_summary", "arguments": "{"}}]}}]}, None)
        self.assertFalse(result["validToolJson"])

    def test_answer_requires_numeric_exact_value(self):
        def response(content):
            return {"choices": [{"message": {"content": content}}]}
        self.assertTrue(benchmark.score_answer(response('{"answer":19.75}'), 19.75))
        self.assertFalse(benchmark.score_answer(response('{"answer":19.74}'), 19.75))
        self.assertFalse(benchmark.score_answer(response('{"answer":true}'), 1))


if __name__ == "__main__":
    unittest.main()
