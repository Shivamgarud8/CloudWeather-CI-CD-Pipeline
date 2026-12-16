"""Search history. Uses PostgreSQL when DATABASE_URL is set, otherwise a local SQLite file."""
import logging
import os
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import DateTime, Float, Integer, String, create_engine, delete, func, select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

logger = logging.getLogger(__name__)


class Base(DeclarativeBase):
    pass


class Search(Base):
    __tablename__ = "weather_searches"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    region: Mapped[str] = mapped_column(String(200), default="")
    country: Mapped[str] = mapped_column(String(200), default="")
    latitude: Mapped[float] = mapped_column(Float)
    longitude: Mapped[float] = mapped_column(Float)
    temperature: Mapped[float | None] = mapped_column(Float)
    humidity: Mapped[float | None] = mapped_column(Float)
    aqi: Mapped[int | None] = mapped_column(Integer)
    outdoor_score: Mapped[int | None] = mapped_column(Integer)
    searched_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), index=True)


def database_url():
    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        folder = Path(__file__).parent / "data"
        folder.mkdir(exist_ok=True)
        return f"sqlite:///{folder / 'cloudweather.db'}"
    # Hosting providers hand out postgres:// or postgresql://; SQLAlchemy needs the driver name.
    for prefix in ("postgres://", "postgresql://"):
        if url.startswith(prefix):
            return "postgresql+psycopg://" + url[len(prefix):]
    return url


class History:
    """Every method survives a database outage: the weather must keep working without it."""

    def __init__(self, url=None):
        url = url or database_url()
        options = {"connect_args": {"connect_timeout": 5}} if url.startswith("postgresql") else {}
        self._ready = False
        try:
            self.engine = create_engine(url, pool_pre_ping=True, **options)
            self.kind = self.engine.dialect.name
        except ModuleNotFoundError as exc:
            # Some Python builds (often pyenv) ship without sqlite3.
            logger.warning("Search history is off: %s. Set DATABASE_URL or use a Python with sqlite3.", exc)
            self.engine = None
            self.kind = "none"

    def _prepare(self):
        if self.engine is None:
            raise SQLAlchemyError("No database driver available")
        if not self._ready:
            try:
                Base.metadata.create_all(self.engine)
            except SQLAlchemyError:
                # Two workers can race to create the table; a second look settles it.
                Base.metadata.create_all(self.engine)
            self._ready = True

    def is_up(self):
        try:
            self._prepare()
            with self.engine.connect() as connection:
                connection.execute(text("SELECT 1"))
            return True
        except SQLAlchemyError:
            logger.exception("Database check failed")
            return False

    def save(self, data):
        place, air = data["place"], data["air"]
        try:
            self._prepare()
            with Session(self.engine) as session:
                session.add(Search(
                    name=place["name"], region=place["region"], country=place["country"],
                    latitude=place["latitude"], longitude=place["longitude"],
                    temperature=data["current"]["temperature"], humidity=data["current"]["humidity"],
                    aqi=air["aqi"] if air else None, outdoor_score=data["outdoor"]["score"],
                ))
                session.commit()
            return True
        except SQLAlchemyError:
            logger.exception("Could not save the search")
            return False

    def recent(self, limit=8):
        """Latest snapshot of each place, newest first. None when the database is down."""
        latest = select(func.max(Search.id)).group_by(Search.latitude, Search.longitude)
        query = select(Search).where(Search.id.in_(latest)).order_by(Search.id.desc()).limit(limit)
        try:
            self._prepare()
            with Session(self.engine) as session:
                return [{
                    "name": row.name, "region": row.region, "country": row.country,
                    "latitude": row.latitude, "longitude": row.longitude,
                    "temperature": row.temperature, "humidity": row.humidity,
                    "aqi": row.aqi, "outdoor_score": row.outdoor_score,
                    "searched_at": _utc_iso(row.searched_at),
                } for row in session.scalars(query)]
        except SQLAlchemyError:
            logger.exception("Could not read the history")
            return None

    def clear(self):
        try:
            self._prepare()
            with Session(self.engine) as session:
                session.execute(delete(Search))
                session.commit()
            return True
        except SQLAlchemyError:
            logger.exception("Could not clear the history")
            return False


def _utc_iso(moment):
    # SQLite drops the timezone; the stored value is always UTC.
    return (moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)).isoformat()
