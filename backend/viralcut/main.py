"""ViralCut AI server: one process, one port, listening on 127.0.0.1 only."""

from __future__ import annotations

import asyncio
import json
import logging
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.middleware.base import BaseHTTPMiddleware

from . import __version__, config
from .analysis import pipeline  # noqa: F401  (registers job handlers)
from .api.routes import router
from .core import db, models  # noqa: F401  (registers the download job)
from .core.bus import bus
from .core.errors import UserError
from .core.jobs import manager
from .video import render  # noqa: F401  (registers render and zip jobs)

log = logging.getLogger("viralcut")


def allowed_hosts() -> set[str]:
    port = config.PORT
    return {f"127.0.0.1:{port}", f"localhost:{port}", "127.0.0.1", "localhost", "testserver"}


def allowed_origins() -> set[str]:
    port = config.PORT
    return {f"http://127.0.0.1:{port}", f"http://localhost:{port}", "http://testserver", *config.DEV_ORIGINS}


class LocalOnly(BaseHTTPMiddleware):
    """Blocks requests from other websites (origin check) and DNS rebinding (host check)."""

    async def dispatch(self, request: Request, call_next: Any) -> Response:
        host = request.headers.get("host", "")
        if host not in allowed_hosts():
            return JSONResponse({"error": {"title": "Blocked", "why": "Unknown host", "next": "", "code": "host"}},
                                status_code=403)
        origin = request.headers.get("origin")
        if origin is not None and origin not in allowed_origins():
            return JSONResponse({"error": {"title": "Blocked", "why": "Requests from other websites are not allowed.",
                                           "next": "", "code": "origin"}}, status_code=403)
        response: Response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Frame-Options"] = "DENY"
        return response


def create_app(start_jobs: bool = True) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        db.init()
        bus.bind_loop(asyncio.get_running_loop())
        if start_jobs:
            manager.start()
        yield
        if start_jobs:
            manager.stop()

    app = FastAPI(title="ViralCut AI", version=__version__, lifespan=lifespan, docs_url=None, redoc_url=None,
                  openapi_url=None)
    app.add_middleware(LocalOnly)

    @app.exception_handler(UserError)
    async def _user_error(_req: Request, exc: UserError) -> JSONResponse:
        return JSONResponse({"error": exc.to_dict()}, status_code=exc.status)

    @app.exception_handler(RequestValidationError)
    async def _bad_request(_req: Request, exc: RequestValidationError) -> JSONResponse:
        return JSONResponse({"error": UserError("Some details were not valid", "The request had a missing or "
                                                "out-of-range value.", "Check the fields and try again.",
                                                details=str(exc.errors())[:2000], code="invalid").to_dict()},
                            status_code=422)

    @app.exception_handler(Exception)
    async def _any_error(_req: Request, exc: Exception) -> JSONResponse:
        log.exception("unhandled")
        return JSONResponse({"error": UserError("Something went wrong", "The server hit an unexpected error.",
                                                "Try again. If it keeps happening, restart ViralCut.",
                                                details=f"{type(exc).__name__}: {exc}", code="internal").to_dict()},
                            status_code=500)

    app.include_router(router)

    @app.websocket("/api/ws")
    async def ws(socket: WebSocket) -> None:
        origin = socket.headers.get("origin")
        if origin is None or origin not in allowed_origins() or socket.headers.get("host", "") not in allowed_hosts():
            await socket.close(code=1008)
            return
        await socket.accept()
        q = bus.subscribe()
        try:
            while True:
                try:
                    event = await asyncio.wait_for(q.get(), timeout=20)
                    await socket.send_text(json.dumps(event, default=str))
                except asyncio.TimeoutError:
                    await socket.send_text('{"type":"ping"}')
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            bus.unsubscribe(q)

    front = config.frontend_dir()
    if front.exists():
        app.mount("/_next", StaticFiles(directory=front / "_next"), name="next")

        @app.get("/{path:path}", include_in_schema=False)
        async def spa(path: str) -> Response:
            # Static export pages: /, /create/, /project/, ... Each has its own index.html.
            clean = path.strip("/")
            if ".." in clean.split("/"):
                return Response(status_code=404)
            candidates = [front / clean / "index.html", front / f"{clean}.html", front / clean] if clean else \
                [front / "index.html"]
            for c in candidates:
                try:
                    c = c.resolve()
                    if c.is_file() and front.resolve() in c.parents:
                        return FileResponse(c)
                except OSError:
                    continue
            nf = front / "404.html"
            return FileResponse(nf, status_code=404) if nf.exists() else Response(status_code=404)
    else:
        @app.get("/", include_in_schema=False)
        async def no_front() -> JSONResponse:
            return JSONResponse({"message": "The interface has not been built yet. Run setup first."})

    return app


app = create_app()
