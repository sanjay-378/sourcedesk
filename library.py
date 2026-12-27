import csv
import io
import itertools
import json
import os
import re
import sqlite3
import tempfile
import time
import xml.etree.ElementTree as ET
import zipfile
from contextlib import closing, contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
MAX_UPLOAD = 25 * 1024 * 1024
MAX_ROWS = 200_000
TABLE = re.compile(r"d[0-9]+_t[0-9]+")
STOP = set("a an and are as at be by can describe did do does for from had has have how i in is it me of on or please show tell that the their this to was were what when where which who will with would you".split())


@contextmanager
def database():
    DATA.mkdir(exist_ok=True)
    with closing(sqlite3.connect(DATA / "library.sqlite3", timeout=15)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA trusted_schema=OFF")
        conn.execute("PRAGMA foreign_keys=ON")
        with conn:
            yield conn


def initialize():
    with database() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS documents (
            id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
            kind TEXT NOT NULL, units INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS web_images (
            document_id INTEGER PRIMARY KEY REFERENCES documents ON DELETE CASCADE,
            images_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS datasets (
            document_id INTEGER NOT NULL REFERENCES documents ON DELETE CASCADE,
            storage TEXT PRIMARY KEY, label TEXT NOT NULL, columns_json TEXT NOT NULL,
            row_count INTEGER NOT NULL
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5(
            body, document_id UNINDEXED, location UNINDEXED,
            tokenize='porter unicode61 remove_diacritics 2'
        );
        """)


def quote(name):
    return '"' + str(name).replace('"', '""') + '"'


def chunks(body):
    words = body.split()
    for start in range(0, len(words), 270):
        yield " ".join(words[start:start + 320])
        if start + 320 >= len(words):
            break


def cell(value):
    if value is None or isinstance(value, (int, float)):
        return value
    if isinstance(value, bytes):
        return None
    return str(value)[:12000]


def csv_cell(value):
    value = value.strip()
    if not value:
        return None
    if re.fullmatch(r"[+-]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?", value) and len(value) < 17:
        return float(value) if "." in value else int(value)
    return cell(value)


def save_table(conn, doc_id, index, label, header, rows, transform=cell):
    header = list(header)
    if not 1 <= len(header) <= 250:
        raise ValueError("A table must have between 1 and 250 columns.")
    names = []
    seen = set()
    for number, value in enumerate(header, 1):
        base = str(value or "").replace("\x00", "").strip()[:100] or f"column_{number}"
        name = base
        suffix = 2
        while name.casefold() in seen:
            name = f"{base}_{suffix}"
            suffix += 1
        seen.add(name.casefold())
        names.append(name)
    storage = f"d{doc_id}_t{index}"
    conn.execute(f"CREATE TABLE {storage} ({', '.join(map(quote, names))})")
    insert = f"INSERT INTO {storage} VALUES ({','.join('?' for _ in names)})"
    sample = []
    count = 0
    batch = []
    for count, row in enumerate(rows, 1):
        if count > MAX_ROWS:
            raise ValueError(f"Tables may have up to {MAX_ROWS:,} rows.")
        if len(row) > len(names):
            raise ValueError(f"Table {label!r} has a row wider than its header.")
        values = tuple(transform(value) for value in row) + (None,) * (len(names) - len(row))
        batch.append(values)
        if count <= 60:
            sample.append(" | ".join(f"{name}: {value}" for name, value in zip(names, values) if value is not None)[:1200])
        if len(batch) == 1000:
            conn.executemany(insert, batch)
            batch.clear()
    conn.executemany(insert, batch)
    conn.execute("INSERT INTO datasets VALUES (?, ?, ?, ?, ?)", (doc_id, storage, label, json.dumps(names), count))
    return count, f"Table {label}. {count} rows. Columns: {', '.join(names)}. Sample rows: " + "\n".join(sample)


def import_sqlite(raw):
    with tempfile.TemporaryDirectory(dir=DATA) as directory:
        path = Path(directory) / "upload.sqlite"
        path.write_bytes(raw)
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as source:
            source.execute("PRAGMA trusted_schema=OFF")
            source.execute("PRAGMA query_only=ON")
            tables = [(name, cols) for schema, name, kind, cols, *_ in source.execute("PRAGMA table_list")
                      if schema == "main" and kind == "table" and not name.startswith("sqlite_")]
            if len(tables) > 40:
                raise ValueError("SQLite uploads may contain up to 40 tables.")
            for name, cols in tables:
                if cols > 250 or "\x00" in name:
                    raise ValueError("An uploaded table has an unsupported schema.")
                rows = source.execute(f"SELECT * FROM {quote(name)}")
                yield name, [column[0] for column in rows.description], rows, cell


def table_inputs(kind, name, raw):
    if kind in {"csv", "tsv"}:
        rows = csv.reader(io.StringIO(raw.decode("utf-8-sig")), delimiter="\t" if kind == "tsv" else ",")
        yield Path(name).stem, next(rows, []), (row for row in rows if row), csv_cell
    elif kind == "xlsx":
        from openpyxl import load_workbook
        workbook = load_workbook(io.BytesIO(raw), read_only=True, data_only=True, keep_links=False)
        try:
            if len(workbook.worksheets) > 40:
                raise ValueError("Workbooks may contain up to 40 sheets.")
            for sheet in workbook.worksheets:
                if (sheet.max_column or 0) > 250:
                    raise ValueError("A worksheet has more than 250 columns.")
                rows = sheet.values
                header = next(rows, ())
                if header and any(value is not None for value in header):
                    yield sheet.title, header, rows, cell
        finally:
            workbook.close()
    else:
        yield from import_sqlite(raw)


def word_text(raw):
    namespace = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            entry = archive.getinfo("word/document.xml")
            if entry.file_size > 12 * 1024 * 1024:
                raise ValueError("The Word document contains too much text to index.")
            data = archive.read(entry)
        if b"<!DOCTYPE" in data.replace(b"\x00", b"") or b"<!ENTITY" in data.replace(b"\x00", b""):
            raise ValueError("The Word document contains unsupported XML declarations.")
        root = ET.fromstring(data)
    except (zipfile.BadZipFile, KeyError, ET.ParseError, RuntimeError):
        raise ValueError("Could not read this Word file. Save it as an unencrypted .docx and retry.") from None
    return "\n".join("".join(node.text or "" for node in paragraph.iter(namespace + "t"))
                     for paragraph in root.iter(namespace + "p"))


def ingest(name, raw, *, source_url=None, web_page=False, images=()):
    name = Path(name.replace("\\", "/")).name[:220]
    kind = Path(name).suffix.lower().lstrip(".")
    if not raw or kind not in {"pdf", "docx", "txt", "md", "csv", "tsv", "xlsx", "db", "sqlite", "sqlite3"}:
        raise ValueError("Choose a nonempty PDF, DOCX, TXT, MD, CSV, TSV, XLSX, or SQLite file.")
    display_name = Path(name).stem if web_page else name
    display_kind = "url" if web_page else kind
    with database() as conn:
        cursor = conn.execute("INSERT INTO documents(name, kind) VALUES (?, ?)", (display_name, display_kind))
        doc_id = cursor.lastrowid
        units = 0

        def index(body, location):
            if source_url:
                location = f"{location} ? {source_url}"
            conn.executemany("INSERT INTO passages VALUES (?, ?, ?)",
                             ((chunk, doc_id, location) for chunk in chunks(body)))

        if kind == "pdf":
            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(raw))
            if reader.is_encrypted:
                raise ValueError("Unlock the PDF before uploading it.")
            if len(reader.pages) > 500:
                raise ValueError("PDFs may have up to 500 pages.")
            for page_number, page in enumerate(reader.pages, 1):
                body = (page.extract_text() or "").strip()
                if body:
                    index(body, f"Page {page_number}")
                    units += 1
        elif kind in {"txt", "md", "docx"}:
            body = (word_text(raw) if kind == "docx" else raw.decode("utf-8-sig")).strip()
            if body:
                index(body, "Text")
                units = 1
        else:
            for number, (label, header, rows, transform) in enumerate(table_inputs(kind, name, raw), 1):
                _, summary = save_table(conn, doc_id, number, label, header, rows, transform)
                index(summary, f"Table {label} (schema and sample)")
                units += 1
        if not units:
            raise ValueError("No readable content found. Scanned PDFs need a searchable text layer.")
        conn.execute("UPDATE documents SET units=? WHERE id=?", (units, doc_id))
        if images:
            conn.execute("INSERT INTO web_images VALUES (?, ?)", (doc_id, json.dumps(images)))
        return {"id": doc_id, "name": display_name, "kind": display_kind, "units": units, "images": list(images)}


def documents():
    with database() as conn:
        rows = conn.execute("""
            SELECT d.*, w.images_json FROM documents d
            LEFT JOIN web_images w ON w.document_id=d.id ORDER BY d.id DESC
        """)
        result = []
        for row in rows:
            document = dict(row)
            document["images"] = json.loads(document.pop("images_json") or "[]")
            result.append(document)
        return result


def remove(doc_id):
    with database() as conn:
        for row in conn.execute("SELECT storage FROM datasets WHERE document_id=?", (doc_id,)):
            if TABLE.fullmatch(row["storage"]):
                conn.execute(f"DROP TABLE {row['storage']}")
        conn.execute("DELETE FROM passages WHERE document_id=?", (doc_id,))
        return bool(conn.execute("DELETE FROM documents WHERE id=?", (doc_id,)).rowcount)


def retrieve(question, previous, ids):
    placeholders = ",".join("?" for _ in ids)
    filter_sql = f"CAST(p.document_id AS INTEGER) IN ({placeholders})"
    base = f"""SELECT d.name, p.location, p.body
               FROM passages p JOIN documents d ON d.id=p.document_id WHERE {filter_sql}"""
    words = dict.fromkeys(word for word in re.findall(r"[^\W_]+", f"{question} {previous}".lower())
                         if len(word) > 1 and word not in STOP)
    match = " OR ".join(f'"{word}"' for word in itertools.islice(words, 32))
    with database() as conn:
        rows = conn.execute(base + " AND passages MATCH ? ORDER BY bm25(passages) LIMIT 8", (*ids, match)).fetchall() if match else []
        if not rows:
            rows = conn.execute(base + " ORDER BY p.rowid LIMIT 5", ids).fetchall()
        schema = [dict(row) for row in conn.execute(f"""
            SELECT s.storage, s.label, s.columns_json, s.row_count, d.name
            FROM datasets s JOIN documents d ON d.id=s.document_id
            WHERE s.document_id IN ({placeholders}) ORDER BY s.document_id DESC LIMIT 30
        """, ids)]
    return [dict(row) for row in rows], schema


SQL_FUNCTIONS = set("abs avg cast coalesce count date datetime ifnull instr julianday length lower ltrim max min nullif replace round rtrim strftime substr substring sum total trim typeof upper like glob printf dense_rank rank row_number lag lead".split())


def query_tables(sql, schema):
    allowed = {item["storage"] for item in schema}
    with closing(sqlite3.connect((DATA / "library.sqlite3").as_uri() + "?mode=ro", uri=True)) as conn:
        conn.execute("PRAGMA query_only=ON")
        conn.execute("PRAGMA trusted_schema=OFF")
        conn.setlimit(sqlite3.SQLITE_LIMIT_SQL_LENGTH, 12000)
        conn.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 1_000_000)
        deadline = time.monotonic() + 3
        conn.set_progress_handler(lambda: int(time.monotonic() >= deadline), 3000)
        accessed = set()

        def authorize(action, name, detail, database_name, origin):
            if action == sqlite3.SQLITE_READ and database_name == "main" and name in allowed:
                accessed.add(name)
                return sqlite3.SQLITE_OK
            if action == sqlite3.SQLITE_SELECT or (action == sqlite3.SQLITE_FUNCTION and detail in SQL_FUNCTIONS):
                return sqlite3.SQLITE_OK
            return sqlite3.SQLITE_DENY

        conn.set_authorizer(authorize)
        cursor = conn.execute(sql)
        if not accessed:
            raise ValueError("The query did not read an uploaded table.")
        rows = cursor.fetchmany(101)
        truncated = len(rows) > 100
        clean = []
        for row in rows[:100]:
            values = [str(value)[:300] if isinstance(value, (str, bytes)) else value for value in row]
            if len(json.dumps(clean, ensure_ascii=False)) + len(json.dumps(values, ensure_ascii=False)) > 18000:
                truncated = True
                break
            clean.append(values)
        return {"columns": [item[0] for item in cursor.description], "rows": clean,
                "truncated": truncated, "tables": [f"{row['name']} / {row['label']}" for row in schema if row["storage"] in accessed]}
