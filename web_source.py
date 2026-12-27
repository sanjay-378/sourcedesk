"""Fetch public sources without granting access to the local network."""

import http.client
import ipaddress
import re
import socket
import ssl
import time
from html.parser import HTMLParser
from pathlib import PurePosixPath
from urllib.parse import quote, unquote, urljoin, urlsplit

from library import MAX_UPLOAD, ingest

DOWNLOAD_TYPES = {
    "application/pdf": ".pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "text/csv": ".csv",
    "text/tab-separated-values": ".tsv",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/vnd.sqlite3": ".sqlite3",
    "text/markdown": ".md",
    "text/plain": ".txt",
}
EXTENSIONS = set(DOWNLOAD_TYPES.values()) | {".db", ".sqlite"}
REDIRECTS = {301, 302, 303, 307, 308}


class PageText(HTMLParser):
    ignored = {"script", "style", "noscript", "svg", "template", "nav", "footer"}
    blocks = {"p", "article", "section", "div", "li", "tr", "br", "h1", "h2", "h3", "h4"}

    def __init__(self, url):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.url = url
        self.images = {}
        self.hidden = []
        self.title = []
        self.in_title = False

    def handle_starttag(self, tag, attrs):
        if not self.hidden and tag in {"img", "meta"} and len(self.images) < 24:
            attributes = dict(attrs)
            if tag == "img":
                source = attributes.get("src") or attributes.get("data-src")
                alt = (attributes.get("alt") or "").strip()
            else:
                source = attributes.get("content") if attributes.get("property") == "og:image" else None
                alt = ""
            if source and len(source) <= 2048:
                try:
                    url = urljoin(self.url, source)
                    parsed = urlsplit(url)
                    if (parsed.scheme == "https" and parsed.hostname and parsed.username is None and
                            parsed.port in {None, 443} and not any(ord(c) <= 32 or c == chr(92) for c in url)):
                        self.images[url] = {"url": url, "alt": alt[:200] or self.images.get(url, {}).get("alt", "")}
                except ValueError:
                    pass
        if tag in self.ignored:
            self.hidden.append(tag)
        if tag == "title":
            self.in_title = True
        if not self.hidden:
            if tag in self.blocks:
                self.parts.append("\n")
            elif tag in {"td", "th"}:
                self.parts.append(" | ")

    def handle_endtag(self, tag):
        if self.hidden and self.hidden[-1] == tag:
            self.hidden.pop()
        if tag == "title":
            self.in_title = False
        if not self.hidden and tag in self.blocks:
            self.parts.append("\n")

    def handle_data(self, data):
        if self.in_title:
            self.title.append(data)
        elif not self.hidden:
            self.parts.append(data)


def public_address(host, port):
    addresses = {item[4][0] for item in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)}
    for address in addresses:
        ip = ipaddress.ip_address(address)
        if ip.version == 6 and ip.ipv4_mapped:
            ip = ip.ipv4_mapped
        if not ip.is_global or ip.is_multicast or ip.is_reserved:
            raise ValueError("Use a publicly accessible URL.")
    return sorted(addresses)[0]


def fetch(url):
    deadline = time.monotonic() + 25
    for _ in range(5):
        if len(url) > 2048 or any(ord(char) <= 32 or ord(char) == 127 for char in url) or "\\" in url:
            raise ValueError("Enter a valid public HTTP or HTTPS URL.")
        parsed = urlsplit(url)
        port = 443 if parsed.scheme == "https" else 80
        if (parsed.scheme not in {"http", "https"} or not parsed.hostname or
                parsed.username is not None or parsed.port not in {None, port}):
            raise ValueError("Use a public HTTP or HTTPS URL on its standard port.")
        host = parsed.hostname.encode("idna").decode("ascii")
        address = public_address(host, port)
        timeout = min(8, deadline - time.monotonic())
        if timeout <= 0:
            raise ValueError("The page took too long to respond.")
        if parsed.scheme == "https":
            conn = http.client.HTTPSConnection(host, port, timeout=timeout, context=ssl.create_default_context())
        else:
            conn = http.client.HTTPConnection(host, port, timeout=timeout)
        # Pin the connection to the validated address and retain TLS hostname verification.
        conn._create_connection = lambda _, *args: socket.create_connection((address, port), *args)
        target = quote(parsed.path or "/", safe="/%:@!$&'()*+,;=-._~")
        if parsed.query:
            target += "?" + quote(parsed.query, safe="%/?@:!$&'()*+,;=-._~")
        try:
            conn.request("GET", target, headers={"User-Agent": "SourceDesk/1.0", "Accept-Encoding": "identity"})
            with conn.getresponse() as response:
                if response.status in REDIRECTS and response.getheader("Location"):
                    url = urljoin(url, response.getheader("Location"))
                    continue
                if response.status != 200:
                    raise ValueError(f"The website returned HTTP {response.status}. Use a public link or upload the file directly.")
                if response.getheader("Content-Encoding", "identity").lower() != "identity":
                    raise ValueError("This website returned an unsupported content encoding.")
                media = response.headers.get_content_type()
                limit = 5 * 1024 * 1024 if media in {"text/html", "application/xhtml+xml"} else MAX_UPLOAD
                if response.length is not None and response.length > limit:
                    raise ValueError("The linked content exceeds the size limit.")
                body = bytearray()
                while chunk := response.read1(65536):
                    body.extend(chunk)
                    if len(body) > limit:
                        raise ValueError("The linked content exceeds the size limit.")
                    if time.monotonic() > deadline:
                        raise ValueError("The page took too long to download.")
                return url, media, response.headers.get_content_charset(), bytes(body)
        finally:
            conn.close()
    raise ValueError("The link redirects too many times.")


def ingest_url(url):
    try:
        url, media, charset, body = fetch(url.strip())
    except (OSError, http.client.HTTPException, UnicodeError) as error:
        raise ValueError("Could not read the URL. Check that it opens publicly.") from error
    parsed = urlsplit(url)
    if media in {"text/html", "application/xhtml+xml"}:
        page = PageText(url)
        try:
            page.feed(body.decode(charset or "utf-8", errors="replace"))
        except LookupError:
            page.feed(body.decode("utf-8", errors="replace"))
        page.close()
        title = " ".join(" ".join(page.title).split()) or parsed.hostname
        text = re.sub(r"\n[ \t\r\n]+", "\n", "".join(page.parts)).strip()
        if not text:
            raise ValueError("No readable text found. The page may need sign-in or JavaScript.")
        return ingest(title.replace("/", "-").replace("\\", "-")[:200] + ".txt",
                      f"{title}\n\n{text}".encode("utf-8"), source_url=url, web_page=True, images=list(page.images.values()))
    name = PurePosixPath(unquote(parsed.path)).name[:200]
    extension = PurePosixPath(name).suffix.lower()
    if extension not in EXTENSIONS:
        if media not in DOWNLOAD_TYPES:
            raise ValueError("This URL must point to a readable web page or a supported file.")
        name = (name or parsed.hostname) + DOWNLOAD_TYPES[media]
    if media in {"text/plain", "text/markdown", "text/csv", "text/tab-separated-values"} and charset:
        try:
            body = body.decode(charset).encode("utf-8")
        except (LookupError, UnicodeError):
            raise ValueError("The linked file uses an unsupported text encoding.") from None
    return ingest(name, body, source_url=url)
