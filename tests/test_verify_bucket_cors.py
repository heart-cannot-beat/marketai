"""Release bucket probe, CORS verify mode: the browser's own preflights.

The rule is set once on the bucket (the R2 token reaches only objects), so the
Release proves it the way a browser would: OPTIONS for the signed PUT (with
the upload's headers) and the signed GET, from every Web origin.
"""
from __future__ import annotations

import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from app.platform.blob_store import BlobStoreError
from scripts.verify_railway_bucket import check_browser_cors, preflight_problems

ORIGIN = "https://ads.example"
PUT_HEADERS = {"Content-Type": "application/octet-stream", "x-amz-meta-sha256": "abc"}


class PreflightProblemsTests(unittest.TestCase):
    def test_a_rule_like_the_release_writes_passes(self) -> None:
        headers = {
            "Access-Control-Allow-Origin": ORIGIN,
            "Access-Control-Allow-Methods": "GET, HEAD, PUT",
            "Access-Control-Allow-Headers": "content-type,x-amz-meta-sha256",
        }
        self.assertEqual(preflight_problems(200, headers, ORIGIN, "PUT", list(PUT_HEADERS)), [])
        self.assertEqual(preflight_problems(204, headers, ORIGIN, "GET"), [])

    def test_wildcards_are_accepted(self) -> None:
        headers = {
            "access-control-allow-origin": "*",
            "access-control-allow-methods": "PUT",
            "access-control-allow-headers": "*",
        }
        self.assertEqual(preflight_problems(200, headers, ORIGIN, "PUT", list(PUT_HEADERS)), [])

    def test_what_a_browser_would_refuse_is_reported(self) -> None:
        self.assertEqual(
            preflight_problems(403, {}, ORIGIN, "PUT", list(PUT_HEADERS)),
            [
                "PUT preflight answered 403",
                "PUT preflight does not allow the origin",
                "PUT preflight does not allow PUT",
                "PUT preflight does not allow 2 request header(s)",
            ],
        )
        other_origin = {
            "Access-Control-Allow-Origin": "https://other.example",
            "Access-Control-Allow-Methods": "GET",
        }
        self.assertEqual(
            preflight_problems(200, other_origin, ORIGIN, "GET"),
            ["GET preflight does not allow the origin"],
        )


class _Bucket(BaseHTTPRequestHandler):
    allowed_origins: tuple[str, ...] = ()

    def do_OPTIONS(self) -> None:  # noqa: N802 - http.server API
        origin = self.headers.get("Origin", "")
        if origin not in self.allowed_origins:
            self.send_response(403)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, PUT")
        self.send_header("Access-Control-Allow-Headers", self.headers.get("Access-Control-Request-Headers", ""))
        self.end_headers()

    def log_message(self, *args: object) -> None:
        pass


class CheckBrowserCorsTests(unittest.TestCase):
    def serve(self, allowed: tuple[str, ...]) -> str:
        handler = type("Bucket", (_Bucket,), {"allowed_origins": allowed})
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}/bucket/key?X-Amz-Signature=secret-ish"

    def test_passes_when_the_bucket_rule_names_the_origin(self) -> None:
        url = self.serve((ORIGIN,))
        self.assertEqual(check_browser_cors((ORIGIN,), url, PUT_HEADERS, url), {"origins": 1})

    def test_fails_without_naming_a_url_when_the_rule_is_missing(self) -> None:
        url = self.serve(())
        with self.assertRaises(BlobStoreError) as raised:
            check_browser_cors((ORIGIN,), url, PUT_HEADERS, url)
        message = str(raised.exception)
        self.assertIn("PUT preflight answered 403", message)
        self.assertIn("GET preflight answered 403", message)
        for leak in ("127.0.0.1", "Signature", "secret-ish", "abc"):
            self.assertNotIn(leak, message)


if __name__ == "__main__":
    unittest.main()
