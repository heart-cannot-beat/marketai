"""The Krea adapter's wire format (#368, Task 5.2). A fake transport answers; nothing reaches the network."""
from __future__ import annotations

import asyncio
import io
import json
import logging

import httpx
import pytest
from PIL import Image

from app import config
from app.providers.adapter import ProviderCallRequest, ProviderDispatchError
from app.providers.base import reference_delivery_metadata
from app.providers.deferred import CollectFailed, CollectFinished, CollectPending, SubmittedCall
from app.providers.krea import MODELS, POLL_SECONDS, KreaProvider
from tests.support.library_fixtures import png_bytes

KEY = b"fixture-krea-key"
BASE = config.KREA_BASE_URL
JOB = "job_3f9c2a71-5d0e"
SUBMIT = f"{BASE}/generate/image/google/nano-banana-3"
JOB_URL = f"{BASE}/jobs/{JOB}"
ASSETS = f"{BASE}/assets"
RESULT_URL = "https://files.krea.example/results/out-7731.png"
RESULT_ROUTE = "https://files.krea.example/results/out-7731.png"
OUTPUT = png_bytes((80, 100), (9, 9, 9))
SECRET_PARTS = [KEY.decode(), "files.krea.example", "asset-", "out-7731"]


def jpeg_bytes(colour=(200, 20, 20)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (64, 48), colour).save(buffer, format="JPEG")
    return buffer.getvalue()


def webp_bytes(colour=(20, 200, 20)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (64, 48), colour).save(buffer, format="WEBP", lossless=True)
    return buffer.getvalue()


def make_request(**changes) -> ProviderCallRequest:
    values = {"prompt": "Acme Charge wall charger on a desk", "reference_inputs": (), "aspect_ratio": "4:5",
              "image_size": "1K", "model": "nano-banana-3", "idempotency_key": "item-1",
              "credential": memoryview(KEY)}
    values.update(changes)
    return ProviderCallRequest(**values)


def answer(status=200, body=None, **kwargs):
    def respond(request):
        if body is None:
            return httpx.Response(status, **kwargs)
        return httpx.Response(status, json=body, **kwargs)
    return respond


def job_body(status="processing", **changes) -> dict:
    body = {"job_id": JOB, "status": status, "result": None, "error": None}
    body.update(changes)
    return body


def completed_body(urls=(RESULT_URL,), **changes) -> dict:
    return job_body("completed", result={"urls": list(urls)}, **changes)


class Fake:
    """Records every request; answers from ``routes`` keyed by (method, scheme://host/path)."""

    def __init__(self, **routes):
        self.calls: list[httpx.Request] = []
        self.assets = 0
        self.routes = {("POST", SUBMIT): answer(200, {"job_id": JOB, "status": "backlogged"}),
                       ("POST", ASSETS): self._asset,
                       ("GET", JOB_URL): answer(200, job_body()),
                       ("GET", RESULT_ROUTE): answer(200, content=OUTPUT)}
        for key, value in routes.items():
            method, _, url = key.partition(" ")
            self.routes[(method, url)] = value

    def _asset(self, request):
        self.assets += 1
        return httpx.Response(200, json={"image_url": f"https://files.krea.example/assets/asset-{self.assets}.jpg"})

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        route = self.routes.get((request.method, f"{request.url.scheme}://{request.url.host}{request.url.path}"))
        if route is None:
            pytest.fail(f"unexpected request {request.method} {request.url.host}{request.url.path}")
        if isinstance(route, Exception):
            raise route
        return route(request)

    @property
    def provider(self) -> KreaProvider:
        return KreaProvider(transport=httpx.MockTransport(self))

    def generate_calls(self):
        return [call for call in self.calls if "/generate/" in call.url.path]


def submit(fake, **changes):
    return asyncio.run(fake.provider.submit(make_request(**changes)))


def collect(fake, handle=None, credential=memoryview(KEY)):
    return asyncio.run(fake.provider.collect(handle if handle is not None else {"job_id": JOB}, credential))


def refusal(fake, **changes) -> ProviderDispatchError:
    with pytest.raises(ProviderDispatchError) as err:
        submit(fake, **changes)
    return err.value


def lookup_problem(fake, handle=None) -> ProviderDispatchError:
    with pytest.raises(ProviderDispatchError) as err:
        collect(fake, handle)
    return err.value


# --- submit: the request ---------------------------------------------------------------------


def test_submit_sends_bearer_key_and_exactly_the_listed_fields():
    fake = Fake()
    request = make_request()
    submitted = asyncio.run(fake.provider.submit(request))
    [call] = fake.calls
    assert (call.method, str(call.url)) == ("POST", SUBMIT)
    assert call.headers["authorization"] == f"Bearer {KEY.decode()}"
    assert "idempotency-key" not in call.headers
    assert json.loads(call.content) == {"prompt": "Acme Charge wall charger on a desk", "aspect_ratio": "4:5",
                                        "resolution": "1K"}
    assert isinstance(submitted, SubmittedCall)
    assert submitted.request_id == JOB
    assert submitted.handle == {"job_id": JOB}
    assert submitted.idempotency_key_accepted is False
    assert submitted.metadata == reference_delivery_metadata(request.reference_inputs)


@pytest.mark.parametrize("tier", ["1K", "2K"])
def test_each_tier_sends_its_own_resolution(tier):
    fake = Fake()
    submit(fake, image_size=tier)
    assert json.loads(fake.generate_calls()[0].content)["resolution"] == tier


def test_listed_models_follow_the_table():
    assert list(MODELS) == ["nano-banana-3"]
    assert MODELS["nano-banana-3"].aspect_ratios == {"1:1", "4:5", "9:16", "16:9"}
    assert POLL_SECONDS == 3.0


@pytest.mark.parametrize("changes", [{"model": "nano-banana-2"}, {"image_size": "4K"}])
def test_an_unlisted_model_or_tier_is_not_dispatched(changes):
    fake = Fake()
    error = refusal(fake, **changes)
    assert (error.dispatch_certainty, error.error_code) == ("not_dispatched", "unsupported_model")
    assert fake.calls == []


# --- submit: references ----------------------------------------------------------------------


def multipart_parts(call: httpx.Request) -> list[tuple[dict, bytes]]:
    boundary = call.headers["content-type"].split("boundary=")[1].encode()
    parts = []
    for raw in call.content.split(b"--" + boundary)[1:-1]:
        head, _, content = raw.strip(b"\r\n").partition(b"\r\n\r\n")
        headers = dict(line.decode().split(": ", 1) for line in head.split(b"\r\n"))
        parts.append((headers, content))
    return parts


def test_references_are_uploaded_then_referenced_in_order():
    photos = [jpeg_bytes((200, 20, 20)), jpeg_bytes((20, 20, 200)), png_bytes((40, 30), (5, 6, 7))]
    fake = Fake()
    submit(fake, reference_inputs=tuple(photos))
    uploads = [call for call in fake.calls if call.url.path == "/assets"]
    assert len(uploads) == 3
    assert [call.url.path for call in fake.calls] == ["/assets"] * 3 + ["/generate/image/google/nano-banana-3"]
    for number, (call, photo) in enumerate(zip(uploads, photos), 1):
        assert call.headers["authorization"] == f"Bearer {KEY.decode()}"
        [(headers, content)] = multipart_parts(call)
        assert 'name="file"' in headers["Content-Disposition"]
        assert f'filename="reference-{number}.' in headers["Content-Disposition"]
        assert headers["Content-Type"] == ("image/png" if photo[:4] == b"\x89PNG" else "image/jpeg")
        assert content == photo
    body = json.loads(fake.generate_calls()[0].content)
    assert body["image_urls"] == [f"https://files.krea.example/assets/asset-{n}.jpg" for n in (1, 2, 3)]
    assert set(body) == {"prompt", "aspect_ratio", "resolution", "image_urls"}


def test_a_webp_reference_is_uploaded_as_it_is():
    photo = webp_bytes()
    request = make_request(reference_inputs=(photo,))
    fake = Fake()
    submitted = asyncio.run(fake.provider.submit(request))
    [(headers, content)] = multipart_parts(fake.calls[0])
    assert headers["Content-Type"] == "image/webp"
    assert content == photo
    assert submitted.metadata == reference_delivery_metadata((photo,))


def bad_asset(**fields):
    return answer(200, fields)


@pytest.mark.parametrize("route,code", [
    (answer(401, {"error": {"code": "invalid_key"}}), "credential_rejected"),
    (answer(402, {"status": 402, "message": "balance empty"}), "quota_exhausted"),
    (answer(500, {"message": "oops"}), "krea_upload_failed"),
    (httpx.ConnectError("cannot reach https://files.krea.example/x"), "krea_upload_failed"),
    (httpx.ReadTimeout("slow"), "krea_upload_failed"),
    (bad_asset(other="x"), "krea_upload_failed"),
    (bad_asset(image_url="http://files.krea.example/a.jpg"), "krea_upload_failed"),
    (bad_asset(image_url="https://files.krea.example/" + "a" * 1100), "krea_upload_failed"),
    (answer(200, content=b"not json"), "krea_upload_failed"),
])
def test_a_failed_upload_is_not_dispatched_and_no_generation_is_sent(route, code):
    fake = Fake()
    count = {"n": 0}

    def second_fails(request):
        count["n"] += 1
        return fake._asset(request) if count["n"] == 1 else (_ for _ in ()).throw(route) if isinstance(route, Exception) else route(request)

    fake.routes[("POST", ASSETS)] = second_fails
    error = refusal(fake, reference_inputs=(jpeg_bytes(), jpeg_bytes((1, 2, 3))))
    assert (error.dispatch_certainty, error.error_code) == ("not_dispatched", code)
    assert count["n"] == 2
    assert fake.generate_calls() == []


def test_an_uploaded_asset_link_of_exactly_1024_characters_is_accepted():
    link = "https://files.krea.example/" + "a" * (1024 - len("https://files.krea.example/"))
    assert len(link) == 1024
    fake = Fake()
    fake.routes[("POST", ASSETS)] = answer(200, {"image_url": link})
    submit(fake, reference_inputs=(jpeg_bytes(),))
    assert json.loads(fake.generate_calls()[0].content)["image_urls"] == [link]


def test_an_unreadable_reference_is_not_dispatched():
    fake = Fake()
    error = refusal(fake, reference_inputs=(b"not an image",))
    assert (error.dispatch_certainty, error.error_code) == ("not_dispatched", "invalid_reference")
    assert fake.calls == []


# --- submit: refusals before any request -----------------------------------------------------


def test_an_unlisted_aspect_ratio_is_refused_before_any_request():
    fake = Fake()
    error = refusal(fake, aspect_ratio="3:2")
    assert (error.dispatch_certainty, error.error_code) == ("not_dispatched", "krea_aspect_ratio_unsupported")
    assert fake.calls == []


def test_image_tool_request_is_refused():
    fake = Fake()
    error = refusal(fake, edit_operation="remove_background", reference_inputs=(jpeg_bytes(),))
    assert error.dispatch_certainty == "not_dispatched"
    assert fake.calls == []


@pytest.mark.parametrize("credential", [None, memoryview(b""), memoryview("key é".encode()),
                                        memoryview(b"has space"), memoryview(b"line\nbreak")])
def test_without_a_key_nothing_is_sent(credential):
    fake = Fake()
    error = refusal(fake, credential=credential)
    assert (error.dispatch_certainty, error.error_code) == ("not_dispatched", "credential_rejected")
    assert fake.calls == []


# --- submit: how answers are classified ------------------------------------------------------

REFUSALS = [
    (401, {"error": {"code": "invalid_api_key", "message": "bad key"}}, "credential_rejected", "invalid_api_key"),
    (402, {"status": 402, "message": "Insufficient API credits left"}, "quota_exhausted", None),
    (400, {"code": "invalid_request", "message": "bad field"}, "krea_400", "invalid_request"),
    (403, {"error": {"code": "forbidden", "message": "no"}}, "krea_403", "forbidden"),
    (404, {"message": "none"}, "krea_404", None),
    (410, {"message": "gone"}, "krea_410", None),
    (422, {"error": {"code": "x" * 80, "message": "too long a code"}}, "krea_422", None),
    (429, {"message": "slow down"}, "krea_429", None),
]


@pytest.mark.parametrize("status,body,code,platform_code", REFUSALS)
def test_submit_refusals_are_not_dispatched(status, body, code, platform_code):
    fake = Fake(**{f"POST {SUBMIT}": answer(status, body)})
    error = refusal(fake)
    assert (error.dispatch_certainty, error.error_code) == ("not_dispatched", code)
    expected = {"http_status": status}
    if platform_code:
        expected["error_code"] = platform_code
    assert error.diagnostics == expected
    assert "credits" not in str(error) and "bad field" not in str(error)


@pytest.mark.parametrize("route", [
    httpx.ReadTimeout("slow"),
    httpx.ConnectError("down"),
    answer(500, {"message": "oops"}),
    answer(502, content=b"<html>bad gateway</html>"),
    answer(200, {"status": "backlogged"}),
    answer(200, {"job_id": "a/b"}),
    answer(202, {"job_id": ""}),
    answer(200, {"job_id": "j" * 101}),
    answer(200, content=b"not json"),
    answer(204),
    answer(302, headers={"location": "https://files.krea.example/elsewhere"}),
    answer(408),
    answer(409, {"message": "conflict"}),
    answer(425),
])
def test_a_lost_or_broken_submit_may_have_dispatched(route):
    fake = Fake(**{f"POST {SUBMIT}": route})
    error = refusal(fake)
    assert error.dispatch_certainty == "may_have_dispatched"
    assert len(fake.generate_calls()) == 1


def test_a_job_id_of_exactly_100_characters_is_accepted():
    fake = Fake(**{f"POST {SUBMIT}": answer(200, {"job_id": "j" * 100})})
    assert submit(fake).request_id == "j" * 100


@pytest.mark.parametrize("status", [200, 201, 202])
def test_every_accepting_status_is_accepted(status):
    fake = Fake(**{f"POST {SUBMIT}": answer(status, {"job_id": JOB})})
    assert submit(fake).request_id == JOB


# --- collect ---------------------------------------------------------------------------------


@pytest.mark.parametrize("status", ["backlogged", "queued", "scheduled", "processing", "sampling",
                                    "intermediate-complete", "finalizing"])
def test_collect_pending(status):
    fake = Fake(**{f"GET {JOB_URL}": answer(200, job_body(status))})
    assert collect(fake) == CollectPending(retry_after=3.0)
    [call] = fake.calls
    assert call.headers["authorization"] == f"Bearer {KEY.decode()}"


def test_collect_maps_states():
    fake = Fake(**{f"GET {JOB_URL}": answer(200, completed_body())})
    done = collect(fake)
    assert isinstance(done, CollectFinished)
    assert done.output_bytes == OUTPUT
    assert done.reported == {"model": None, "outputs": 1, "charge": None}
    download = fake.calls[-1]
    assert (download.method, download.url.host) == ("GET", "files.krea.example")
    assert "authorization" not in download.headers

    fake.routes[("GET", JOB_URL)] = answer(200, job_body("failed", error={
        "code": "content_policy", "message": "The prompt was blocked"}))
    failed = collect(fake)
    assert failed == CollectFailed(code="krea_content_policy", said="The prompt was blocked", charge="none",
                                   reported={"model": None, "outputs": 0, "charge": None})

    for error in (None, {"message": "no code"}, {"code": "has space", "message": "odd"}, "plain text"):
        fake.routes[("GET", JOB_URL)] = answer(200, job_body("failed", error=error))
        failed = collect(fake)
        assert (failed.code, failed.charge) == ("krea_failed", "none")

    fake.routes[("GET", JOB_URL)] = answer(200, job_body("cancelled"))
    assert collect(fake) == CollectFailed(code="krea_cancelled", said="", charge="none",
                                          reported={"model": None, "outputs": 0, "charge": None})


@pytest.mark.parametrize("body", [job_body("completed"), job_body("completed", result={}),
                                  job_body("completed", result={"urls": []})])
def test_collect_completed_without_an_image_is_a_failure_with_unknown_charge(body):
    fake = Fake(**{f"GET {JOB_URL}": answer(200, body)})
    failed = collect(fake)
    assert (failed.code, failed.said, failed.charge) == ("krea_no_image", "", "unknown")
    assert [call.url.host for call in fake.calls] == [httpx.URL(BASE).host]


def test_said_keeps_the_platforms_words_without_addresses():
    message = f"Blocked, see {RESULT_URL} for details " + "very long " * 60
    fake = Fake(**{f"GET {JOB_URL}": answer(200, job_body("failed", error={"code": "content_policy",
                                                                           "message": message}))})
    said = collect(fake).said
    assert said.startswith("Blocked, see for details")
    assert "https://" not in said and "krea.example" not in said
    assert len(said) <= 300


@pytest.mark.parametrize("download", [
    httpx.ReadTimeout("slow"),
    httpx.ConnectError("down"),
    answer(503, content=b"busy"),
    answer(404),
    answer(200, content=b""),
    answer(200, content=b"<html>not a picture</html>"),
])
def test_collect_download_failure_is_not_a_failure(download):
    fake = Fake(**{f"GET {JOB_URL}": answer(200, completed_body()), f"GET {RESULT_ROUTE}": download})
    assert lookup_problem(fake).dispatch_certainty == "may_have_dispatched"


def test_collect_download_over_the_size_limit_is_not_a_failure(monkeypatch):
    monkeypatch.setattr("app.providers.krea.MAX_DOWNLOAD_BYTES", 10)
    fake = Fake(**{f"GET {JOB_URL}": answer(200, completed_body())})
    assert lookup_problem(fake).dispatch_certainty == "may_have_dispatched"


@pytest.mark.parametrize("urls", [["http://files.krea.example/out.png"], [None], [""], ["/results/out.png"]])
def test_collect_a_result_link_that_is_not_https_is_not_followed(urls):
    fake = Fake(**{f"GET {JOB_URL}": answer(200, completed_body(urls))})
    assert lookup_problem(fake).dispatch_certainty == "may_have_dispatched"
    assert [call.url.host for call in fake.calls] == [httpx.URL(BASE).host]


@pytest.mark.parametrize("route", [
    answer(401, {"message": "token no longer valid"}),
    answer(402, {"status": 402, "message": "balance empty"}),
    answer(403, {"message": "forbidden"}),
    answer(404, {"message": "no such job"}),
    answer(500, {"message": "oops"}),
    httpx.ConnectError("down"),
    httpx.ReadTimeout("slow"),
    answer(200, content=b"not json"),
    answer(200, ["a list"]),
    answer(200, job_body("teleporting")),
    answer(200, {"job_id": JOB}),
    answer(200, completed_body("not a list") | {"result": {"urls": "https://x.example/a.png"}}),
])
def test_collect_lookup_problems_are_raised_not_answered(route):
    fake = Fake(**{f"GET {JOB_URL}": route})
    assert lookup_problem(fake).dispatch_certainty == "may_have_dispatched"


@pytest.mark.parametrize("handle", [{"job_id": "a/b"}, {"job_id": "../jobs"}, {"job_id": 7}, {"job_id": ""},
                                    {"job_id": "x" * 101}, {"job_id": "x" * 129}, {}, {"job_id": None}, {"job_id": "a b"}])
def test_collect_never_sends_a_request_for_a_malformed_job_id(handle):
    fake = Fake()
    assert lookup_problem(fake, handle).dispatch_certainty == "may_have_dispatched"
    assert fake.calls == []


@pytest.mark.parametrize("credential", [None, memoryview(b""), memoryview(b"has space")])
def test_collect_without_a_key_sends_nothing(credential):
    fake = Fake()
    with pytest.raises(ProviderDispatchError):
        collect(fake, credential=credential)
    assert fake.calls == []


# --- pictures --------------------------------------------------------------------------------


def test_a_webp_picture_is_delivered():
    # The main path stores PNG, JPEG and WebP alike (paid_execution), so the bytes are delivered as they are.
    picture = webp_bytes((12, 34, 56))
    fake = Fake(**{f"GET {JOB_URL}": answer(200, completed_body()), f"GET {RESULT_ROUTE}": answer(200, content=picture)})
    done = collect(fake)
    assert isinstance(done, CollectFinished)
    assert done.output_bytes == picture
    with Image.open(io.BytesIO(done.output_bytes)) as image:
        assert (image.format, image.size) == ("WEBP", (64, 48))
        assert image.convert("RGB").getpixel((0, 0)) == (12, 34, 56)


# --- secrecy ---------------------------------------------------------------------------------


@pytest.fixture
def httpx_enabled(monkeypatch):
    """Alembic's fileConfig, run by earlier database tests, disables loggers that already exist."""
    monkeypatch.setattr(logging.getLogger("httpx"), "disabled", False)


def test_importing_krea_alone_installs_the_log_filter_once():
    from app.providers import private_log
    for name in private_log.FILTERED_LOGGERS:
        ours = [f for f in logging.getLogger(name).filters if isinstance(f, private_log.WithholdPrivateRequests)]
        assert len(ours) == 1, name


def test_key_and_addresses_never_leave_the_request(caplog, httpx_enabled):
    caplog.set_level(logging.DEBUG)
    seen: list[str] = []
    addresses = f"{RESULT_URL} https://files.krea.example/assets/asset-1.jpg"
    leaky = f"{KEY.decode()} {addresses}"

    def keep(*values):
        seen.extend(repr(v) for v in values)

    photo = jpeg_bytes()

    def run(fake, **changes):
        try:
            submitted = submit(fake, reference_inputs=(photo,), **changes)
            keep(submitted.handle, submitted.metadata, submitted.request_id)
            for body in (completed_body(), job_body("failed", error={"code": "content_policy", "message": f"see {addresses}"}),
                         job_body("cancelled"), completed_body([])):
                fake.routes[("GET", JOB_URL)] = answer(200, body)
                result = collect(fake)
                keep(getattr(result, "reported", None), getattr(result, "said", None), getattr(result, "code", None))
        except ProviderDispatchError as exc:
            keep(str(exc), exc.diagnostics, exc.error_code)

    run(Fake())
    for status, body, _, _ in REFUSALS:
        run(Fake(**{f"POST {SUBMIT}": answer(status, {"message": leaky, "code": "oops", "error": {"message": leaky}})}))
    for route in (httpx.ReadTimeout(f"timeout {leaky}"), httpx.ConnectError(f"cannot reach {leaky}"),
                  answer(500, {"message": leaky})):
        run(Fake(**{f"POST {SUBMIT}": route}))
    for route in (httpx.ConnectError(leaky), answer(500, {"message": leaky}), answer(200, {"image_url": "http://x"}),
                  answer(401, {"message": leaky}), answer(402, {"message": leaky})):
        run(Fake(**{f"POST {ASSETS}": route}))
    for route in (httpx.ConnectError(f"{leaky}"), answer(503, text=leaky), answer(200, content=leaky.encode())):
        fake = Fake(**{f"GET {RESULT_ROUTE}": route})
        fake.routes[("GET", JOB_URL)] = answer(200, completed_body())
        with pytest.raises(ProviderDispatchError) as err:
            collect(fake)
        keep(str(err.value), err.value.diagnostics, err.value.error_code)
    for route in (httpx.ConnectError(leaky), answer(401, {"message": leaky}), answer(200, content=leaky.encode())):
        with pytest.raises(ProviderDispatchError) as err:
            collect(Fake(**{f"GET {JOB_URL}": route}))
        keep(str(err.value), err.value.diagnostics, err.value.error_code)

    text = "\n".join(seen + [record.getMessage() for record in caplog.records])
    assert seen, "nothing was collected"
    assert any(record.name == "httpx" for record in caplog.records), "httpx logged nothing: the log half proves nothing"
    for secret in SECRET_PARTS:
        assert secret not in text, secret


# --- the provider itself ---------------------------------------------------------------------


def test_krea_has_no_platform_key_and_waits_by_deferring():
    provider = KreaProvider()
    assert provider.available() is False
    assert provider.deferred is True
    assert provider.single_wait_seconds == 0.0
    assert provider.total_wait_seconds == 1800.0
    assert provider.max_in_flight == 4
    assert provider.default_model == "nano-banana-3"
    assert provider.capabilities.accepts_idempotency_key is False
    assert provider.capabilities.supports_result_lookup_by_request_id is True
    assert (provider.name, provider.label, provider.supports_ref) == ("krea", "Krea", True)
