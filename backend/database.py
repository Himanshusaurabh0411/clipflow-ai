from sqlalchemy import create_engine, event, inspect, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from config import DATABASE_URL, IS_SQLITE

if IS_SQLITE:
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
else:
    engine = create_engine(
        DATABASE_URL,
        pool_pre_ping=True,
        pool_recycle=300,
    )


SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _column_migrations() -> dict[str, dict[str, str]]:
    bool_true = "BOOLEAN DEFAULT 1" if IS_SQLITE else "BOOLEAN DEFAULT TRUE"
    json_arr = "JSON DEFAULT '[]'" if IS_SQLITE else "JSON DEFAULT '[]'::json"
    json_obj = "JSON DEFAULT '{}'" if IS_SQLITE else "JSON DEFAULT '{}'::json"
    float_t = "FLOAT" if IS_SQLITE else "DOUBLE PRECISION"
    return {
        "jobs": {
            "source_video_id": "VARCHAR(64)",
            "caption_style": "VARCHAR(30) DEFAULT 'bold_yellow'",
            "hook_overlay": bool_true,
            "custom_prompt": "TEXT",
            "min_duration": f"{float_t} DEFAULT 30.0",
            "max_duration": f"{float_t} DEFAULT 58.0",
            "raw_blob_url": "VARCHAR(1000)",
            "transcript_blob_url": "VARCHAR(1000)",
        },
        "clips": {
            "hook_banner": "VARCHAR(80) DEFAULT ''",
            "alt_titles": json_arr,
            "pinned_comment": "TEXT DEFAULT ''",
            "ai_insights": json_obj,
            "caption_style": "VARCHAR(30) DEFAULT 'bold_yellow'",
            "framing_mode": "VARCHAR(30) DEFAULT 'center_crop'",
            "hook_overlay": bool_true,
            "render_version": "INTEGER DEFAULT 1",
        },
    }


def _apply_column_migrations() -> None:
    """Add any new columns to an existing database without dropping data."""
    insp = inspect(engine)
    existing_tables = set(insp.get_table_names())
    with engine.begin() as conn:
        for table, columns in _column_migrations().items():
            if table not in existing_tables:
                continue
            existing = {col["name"] for col in insp.get_columns(table)}
            for col_name, col_def in columns.items():
                if col_name not in existing:
                    conn.execute(
                        text(f"ALTER TABLE {table} ADD COLUMN {col_name} {col_def}")
                    )


def init_db() -> None:
    import models  # noqa: F401  (register tables)

    Base.metadata.create_all(bind=engine)
    _apply_column_migrations()
