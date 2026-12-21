"""Withholds httpx's own INFO log line for a request whose address is a secret (a signed upload address, a result
address). Shared by the Mage and Krea adapters; importing this module installs the filter once, in any import order."""
from __future__ import annotations

import contextlib
import contextvars
import logging

# httpx logs "HTTP Request: <method> <full url>" at INFO. The signed upload address and the result address are
# secrets, so while one of those two requests is being sent its log line is withheld; every other line is kept.
_private_request = contextvars.ContextVar("private_request", default=False)


@contextlib.contextmanager
def private_request():
    token = _private_request.set(True)
    try:
        yield
    finally:
        _private_request.reset(token)


class WithholdPrivateRequests(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        return not _private_request.get()


#: The loggers that emit records for a request. A filter on a parent logger never sees a child's records, so
#: httpcore's own child loggers are named one by one.
FILTERED_LOGGERS = ("httpx", "httpcore.connection", "httpcore.http11", "httpcore.http2", "httpcore.proxy",
                    "httpcore.socks")
_FILTER = WithholdPrivateRequests()


def install_log_filter() -> None:
    """Attach the one filter to each emitting logger; calling it again adds nothing. No level is changed."""
    for name in FILTERED_LOGGERS:
        logging.getLogger(name).addFilter(_FILTER)   # addFilter skips a filter already attached


install_log_filter()
