# SourceDesk

SourceDesk is a local React chat app for asking questions about uploaded files. The
Python server stores a searchable library and imported tables in SQLite.

## Run on Windows

Use Node.js 22.12 or later and Python 3.11 or later. In PowerShell, run these
commands from this folder.

```powershell
npm ci
python -m pip install -r requirements.txt
Copy-Item .env.example .env
notepad .env
```

Set `OPENAI_API_KEY`, `GOOGLE_API_KEY`, or both in `.env`. Keep your keys in
that file on your machine. Model names and the local port can also be set there.

```powershell
npm run build
npm start
```

Open [SourceDesk](http://127.0.0.1:8765). Upload files, select the sources and
provider, then ask a question. For example, upload a CSV with Player and Runs
columns and ask “Who scored the most total runs across all matches?”

## Supported files

- Searchable PDFs, including PDFs with extractable table text. Scans require OCR
  before upload. For numerical analysis of a PDF table, export it to CSV or Excel.
- Word DOCX for searchable document text, including text in table cells.
- UTF-8 TXT and Markdown for descriptions and summaries.
- UTF-8 CSV, TSV, and XLSX with headers in the first row.
- SQLite DB, SQLITE, and SQLITE3 files. Export a standalone snapshot using SQLite
  backup when the live database uses a separate WAL file. One SQLite file can
  contain multiple related tables.

Uploads are limited to 25 MB each. Tables can have up to 200,000 rows and 250
columns. The library persists in `data/library.sqlite3`. Chats are kept for the
current page session. Related excerpts, table metadata, and query results are
sent to the selected provider when you ask a question.

Text retrieval uses SQLite FTS5. For table questions, the provider proposes a
read-only query that runs locally against the selected imported tables. Answers
stream as the provider generates them. Citations identify source pages or tables.

## Attach a public URL

Click **+** in the message bar, select **Attach URL**,
paste a public HTTP or HTTPS link, and select **Add link**. The imported source is
selected automatically. Deselect other sources to ask about that link alone.

Readable web pages are indexed as text, including visible table cells. For
full-table calculations, use a direct link to a supported tabular file. Pages
that require sign-in or JavaScript rendering may need a file download instead.
Web pages have a 5 MB limit. Linked files follow the 25 MB upload limit.

## Pictures, tables, and charts

Expand **Pictures** beneath a newly attached web source to view its linked
images. Reattach older web sources to collect their picture links. The browser
loads pictures when you open the gallery, and some sites may block loading.

Questions answered using an imported CSV, Excel, or SQLite table display the
actual query rows. Ask for a bar chart, or click **Show chart** on a numeric
result and choose the metric. The chart shows up to 20 numeric rows.

## Local LLM with Ollama

Run Ollama on the same computer as SourceDesk. Install a chat model in Ollama,
for example with `ollama pull llama3.2:3b`. In SourceDesk, select **Local LLM**,
click **Detect installed models** after downloading a model, and choose it.
The selection is saved in your browser. SourceDesk sends questions and excerpts
to Ollama on this computer. No cloud API key is required.

SourceDesk defaults to Ollama's loopback port 11434. If you configured Ollama to
listen on a different local port, set `OLLAMA_PORT` in SourceDesk's `.env` and
restart SourceDesk.

## Frontend development

Run the Python API on port 8766, then start the Vite frontend in a second
terminal with `npm.cmd run dev`. Vite forwards API requests to the Python server.
Run `npm.cmd run typecheck` for TypeScript checks and `npm.cmd run build` for the
production frontend the Python server serves.
