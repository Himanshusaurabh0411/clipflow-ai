from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from config import DATABASE_URL

engine = create_engine(
    DATABASE_URL,
    connect_args={"check_same_thread": False, "timeout": 30},
)


@event.listens_for(engine, "connect")
def _sqlite_pragmas(dbapi_conn, _record):
    cur = dbapi_conn.cursor()
    cur.execute("PRAGMA journal_mode=WAL")
    cur.execute("PRAGMA foreign_keys=ON")
    cur.close()


SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


_JOB_MIGRATIONS = {
    "source_video_id": "VARCHAR(64)",
    "caption_style": "VARCHAR(30) DEFAULT 'bold_yellow'",
    "hook_overlay": "BOOLEAN DEFAULT 1",
    "custom_prompt": "TEXT",
    "min_duration": "FLOAT DEFAULT 30.0",
    "max_duration": "FLOAT DEFAULT 58.0",
}

_CLIP_MIGRATIONS = {
    "hook_banner": "VARCHAR(80) DEFAULT ''",
    "alt_titles": "JSON DEFAULT '[]'",
    "caption_style": "VARCHAR(30) DEFAULT 'bold_yellow'",
    "framing_mode": "VARCHAR(30) DEFAULT 'center_crop'",
    "hook_overlay": "BOOLEAN DEFAULT 1",
    "render_version": "INTEGER DEFAULT 1",
}


def _apply_column_migrations() -> None:
    """Add any new columns to an existing SQLite database without dropping data."""
    with engine.begin() as conn:
        for table, columns in (("jobs", _JOB_MIGRATIONS), ("clips", _CLIP_MIGRATIONS)):
            existing = {
                row[1]
                for row in conn.execute(text(f"PRAGMA table_info({table})")).fetchall()
            }
            for col_name, col_def in columns.items():
                if col_name not in existing:
                    conn.execute(
                        text(f"ALTER TABLE {table} ADD COLUMN {col_name} {col_def}")
                    )


def init_db() -> None:
    import models  # noqa: F401  (register tables)

    Base.metadata.create_all(bind=engine)
    _apply_column_migrations()
