import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {DragEvent, FormEvent} from 'react';
import * as Drawer from '@radix-ui/react-dialog';
import {AnimatePresence, MotionConfig, LazyMotion, domAnimation, m, useReducedMotion} from 'motion/react';
import {Checkbox, RemoveDialog, Select} from './ui';
import '@fontsource-variable/geist';
import '@fontsource/instrument-serif/400.css';
import '@fontsource/instrument-serif/400-italic.css';
import {createRoot} from 'react-dom/client';
import {ArrowUp, ArrowUpRight, BookOpen, Check, ChevronDown, CircleAlert, CloudUpload, Database, FileText, Link2, Menu, Plus, Table2, Upload, X} from 'lucide-react';
import './style.css';

const examples = ['Summarize the uploaded files', 'What are the key findings?', 'Which entries rank highest?'];
const ollamaInstallCommand = 'ollama pull llama3.2:3b';
const fileTypes = '.pdf,.docx,.txt,.md,.csv,.tsv,.xlsx,.db,.sqlite,.sqlite3';
type Image = {url: string; alt: string};
type Source = {id: number; name: string; kind: string; images?: Image[]};
type Citation = {id: number; name: string; location: string};
type Query = {columns: string[]; rows: (string | number | null)[][]; truncated: boolean; tables: string[]; chart: boolean};
type Provider = 'openai' | 'google' | 'local';
type ChatItem = {role: 'user' | 'assistant'; text: string; status?: string; error?: string; table?: Query; sources?: Citation[]; galleries?: Source[]};
type ChatEvent = {token?: string; status?: string; error?: string; table?: Query; sources?: Citation[]; done?: boolean};
const ease = [0.22, 1, 0.36, 1] as const;
const soft = {duration: .45, ease};
const quick = {duration: .22, ease};

async function read<T>(response: Response): Promise<T> {
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed.');
  return data;
}

function Answer({text}: {text: string}) {
  return text.split('\n').map((line, i) => {
    const content = line.replace(/^#{1,6}\s+/, '').split(/(\*\*[^*]+\*\*|\[\d+\])/g).map((part, j) =>
      part.startsWith('**') ? <strong key={j}>{part.slice(2,-2)}</strong> :
      /^\[\d+\]$/.test(part) ? <sup className="citation-marker" aria-label={'Source ' + part.slice(1,-1)} key={j}>{part.slice(1,-1)}</sup> : part);
    return line ? <div className={line.startsWith('#') ? 'answer-heading' : ''} key={i}>{content}</div> : <br key={i}/>;
  });
}

function SourceImages({images, expanded = false}: {images: Image[]; expanded?: boolean}) {
  const [open, setOpen] = useState(expanded);
  const [failed, setFailed] = useState<string[]>([]);
  return <details className="source-images" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Pictures ({images.length})</summary>
    {open && <div className="image-grid">{images.map(({url, alt}, index) => <figure key={url}>
      {failed.includes(url) ? <div className="image-unavailable">Image unavailable</div> :
        <img src={url} alt={alt || 'Picture ' + (index + 1)} loading="lazy" referrerPolicy="no-referrer"
          onError={() => setFailed(items => [...items, url])}/>}
      <figcaption>{alt || 'Picture ' + (index + 1)}</figcaption>
    </figure>)}</div>}
  </details>;
}

function QueryResult({result}: {result: Query}) {
  const {columns, rows, truncated, tables, chart} = result;
  const metrics = columns.flatMap((_, index) => rows.some(row => typeof row[index] === 'number' && Number.isFinite(row[index])) ? [index] : []);
  const [showChart, setShowChart] = useState(chart && metrics.length > 0);
  const [metric, setMetric] = useState(metrics[0]);
  const labelIndex = columns.findIndex((_, index) => index !== metric && rows.some(row => typeof row[index] === 'string'));
  const plotted = rows.flatMap((row, index) => {
    const value = row[metric];
    return typeof value === 'number' && Number.isFinite(value)
      ? [{label: labelIndex < 0 ? 'Row ' + (index + 1) : String(row[labelIndex] ?? 'Row ' + (index + 1)), value}] : [];
  });
  const visible = plotted.slice(0, 20);
  const min = Math.min(0, ...visible.map(point => point.value));
  const max = Math.max(0, ...visible.map(point => point.value));
  const scale = max - min || 1;
  const axis = -min / scale * 100;
  return <section className="query-result" aria-label="Query results">
    <div className="result-heading"><strong>Query results</strong>
      {!!metrics.length && <button type="button" className="result-toggle" aria-expanded={showChart}
        onClick={() => setShowChart(open => !open)}>{showChart ? 'Hide chart' : 'Show chart'}</button>}
    </div>
    <div className="result-source">{tables.join(' ? ')}</div>
    {showChart && <figure className="result-chart">
      <label>Chart metric <select value={metric} onChange={event => setMetric(Number(event.target.value))}>
        {metrics.map(index => <option key={index} value={index}>{columns[index]}</option>)}
      </select></label>
      {visible.map(({label, value}, index) => <div className="bar-row" key={index}>
        <span className="bar-label" title={label}>{label}</span>
        <span className="bar-track" aria-hidden="true">
          <span className="bar-axis" style={{left: axis + '%'}}/>
          <span className="bar-fill" style={{left: Math.min(axis, axis + value / scale * 100) + '%',
            width: Math.abs(value / scale * 100) + '%'}}/>
        </span>
        <span>{value.toLocaleString()}</span>
      </div>)}
      {plotted.length > visible.length && <figcaption>Showing the first {visible.length} numeric results.</figcaption>}
    </figure>}
    <div className="result-scroll" tabIndex={0} aria-label="Data table">
      <table><thead><tr>{columns.map((column, index) => <th key={index} scope="col">{column}</th>)}</tr></thead>
        <tbody>{rows.map((row, index) => <tr key={index}>{row.map((value, cell) =>
          <td key={cell}>{value === null ? '?' : String(value)}</td>)}</tr>)}</tbody></table>
    </div>
    {!rows.length && <div className="result-note">No rows matched.</div>}
    {truncated && <div className="result-note">Showing a limited set of query results.</div>}
  </section>;
}

function ErrorBox({children}: {children: string}) {
  return <div className="error-box" role="alert"><CircleAlert size={17}/><span>{children}</span></div>;
}

function Citations({sources}: {sources: Citation[]}) {
  const [open, setOpen] = useState(false);
  const reduceMotion = useReducedMotion();
  return <div className="citation-list">
    <button type="button" className="sources-chip" aria-expanded={open} onClick={() => setOpen(!open)}>
      <BookOpen size={14}/> Sources <span>{sources.length}</span><ChevronDown size={13}/>
    </button>
    <AnimatePresence initial={false}>{open && <m.div className="overflow-hidden"
      initial={{height:0, opacity:0}} animate={{height:'auto', opacity:1}} exit={{height:0, opacity:0}} transition={{duration:reduceMotion ? 0 : .32,ease}}>
      <ol>{sources.map(source => <li key={source.id} value={source.id}><strong>{source.name}</strong> ? {source.location}</li>)}</ol>
    </m.div>}</AnimatePresence>
  </div>;
}

function App() {
  const reduceMotion = useReducedMotion();
  const [files, setFiles] = useState<Source[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [providers, setProviders] = useState<Partial<Record<Provider, boolean>>>({});
  const [connection, setConnection] = useState<'loading' | 'ready' | 'offline'>('loading');
  const [removing, setRemoving] = useState<Source | null>(null);
  const [provider, setProvider] = useState<Provider>(() => localStorage.getItem('sourcedesk.local-model') ? 'local' : 'openai');
  const [localModel, setLocalModel] = useState(() => localStorage.getItem('sourcedesk.local-model') || '');
  const [localModels, setLocalModels] = useState<string[]>([]);
  const [showLocal, setShowLocal] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelError, setModelError] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const [chat, setChat] = useState<ChatItem[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const [uploading, setUploading] = useState(false);
  const [attachMenu, setAttachMenu] = useState(false);
  const [attachUrl, setAttachUrl] = useState(false);
  const [url, setUrl] = useState('');
  const [urlError, setUrlError] = useState('');
  const [error, setError] = useState('');
  const [mobile, setMobile] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const removeTrigger = useRef<HTMLButtonElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const ids = files.filter(file => selected.includes(file.id)).map(file => file.id);

  useEffect(() => {
    fetch('/api/library').then(read<{documents: Source[]; providers: Partial<Record<Provider, boolean>>}>).then(data => {
      if (!Array.isArray(data.documents) || !data.providers) throw new Error('Library unavailable.');
      setConnection('ready');
      setFiles(data.documents);
      setProviders(data.providers);
      if (!data.providers.openai && data.providers.google) {
        setProvider(current => current === 'local' ? current : 'google');
      }
    }).catch(() => setConnection('offline'));
  }, []);

  useEffect(() => {
    const pane = bottom.current?.parentElement;
    if (pane && (busy || pane.scrollHeight - pane.scrollTop - pane.clientHeight < 160)) {
      pane.scrollTop = pane.scrollHeight;
    }
  }, [chat, busy]);

  useLayoutEffect(() => {
    const input = composer.current;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 160) + 'px';
  }, [draft]);

  async function detectModels() {
    setLoadingModels(true);
    setModelError('');
    setCopyStatus('');
    try {
      const data = await read<{models: string[]}>(await fetch('/api/local-models'));
      setLocalModels(data.models);
      if (!data.models.length) setModelError('No local models found. Download a model in Ollama, then try again.');
    } catch (err) {
      setLocalModels([]);
      setModelError((err instanceof Error ? err.message : 'Request failed.'));
    } finally {
      setLoadingModels(false);
    }
  }

  function openLocalSetup() {
    setShowLocal(true);
    detectModels();
  }

  async function upload(input: File[]) {
    if (uploading || busy || !input.length) return;
    setUploading(true);
    setError('');
    const failures: string[] = [];
    const added: number[] = [];
    for (const file of input) {
      try {
        if (file.size > 25 * 1024 * 1024) throw new Error('Maximum size is 25 MB.');
        const item = await read<Source>(await fetch('/api/upload', {method:'POST', headers:{
          'X-File-Name': encodeURIComponent(file.name), 'Content-Type':'application/octet-stream'
        }, body:file}));
        added.push(item.id);
        setFiles(items => [item, ...items]);
      } catch (err) { failures.push(file.name + ' — ' + (err instanceof Error ? err.message : 'Request failed.')); }
    }
    if (added.length) setSelected(added);
    setUploading(false);
    setError(failures.join('\n'));
  }

  async function addUrl(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || uploading || !url.trim()) return;
    setUploading(true);
    setUrlError('');
    try {
      const item = await read<Source>(await fetch('/api/url', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({url: url.trim()}),
      }));
      setFiles(items => [item, ...items]);
      setSelected([item.id]);
      setAttachUrl(false);
      setUrl('');
      setMobile(false);
      composer.current?.focus();
    } catch (err) {
      setUrlError((err instanceof Error ? err.message : 'Request failed.'));
    } finally {
      setUploading(false);
    }
  }

  async function remove(id: number) {
    try {
      await read(await fetch('/api/library/' + id, {method:'DELETE'}));
      setFiles(items => items.filter(item => item.id !== id));
      setSelected(items => items.filter(item => item !== id));
      if (document.activeElement === removeTrigger.current) {
        const sidebar = removeTrigger.current?.closest('.sidebar-content');
        sidebar?.querySelector<HTMLButtonElement>('.new')?.focus();
      }
    } catch (err) { setError((err instanceof Error ? err.message : 'Request failed.')); }
  }

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const question = draft.trim();
    if (!question || busy || uploading || !ids.length) return;
    const pictureWord = /\b(?:images?|pictures?|photos?|photographs?|pics?|img|pictograms?)\b/i;
    const pictureRequest = /\b(?:show|display|list|find|give|get|see|view|have|available|include|provide|attach|load|any|want|need)\b/i;
    const wantsPictures = pictureWord.test(question) &&
      (pictureRequest.test(question) || /\b(?:from|on|in)\s+(?:the|this|that|my)\b/i.test(question) ||
        question.trim().split(/\s+/).length <= 2);
    if (wantsPictures) {
      const galleries = files.filter(file => ids.includes(file.id) && file.images?.length);
      setDraft('');
      setError('');
      setChat(items => [...items, {role:'user', text:question}, {role:'assistant', galleries,
        text:galleries.length ? 'Pictures from your selected web sources' : 'No pictures were found in the selected sources.'}]);
      return;
    }
    if (provider === 'local' && !localModel) {openLocalSetup();return;}
    if (provider !== 'local' && !providers[provider]) {setError('Configure a provider to ask text questions.');return;}
    const history = chat.filter(item => item.text && !item.error).slice(-6).map(({role,text}) => ({role,text:text.slice(0,3000)}));
    setDraft('');
    setError('');
    setBusy(true);
    setChat(items => [...items, {role:'user',text:question}, {role:'assistant',text:'',status:'Looking through your sources…'}]);
    const patch = (update: (item: ChatItem) => Partial<ChatItem>) => setChat(items => {
      const last = items.at(-1);
      return last ? [...items.slice(0,-1), {...last, ...update(last)}] : items;
    });
    try {
      const response = await fetch('/api/chat', {method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({question, ids, history, provider, model:provider === 'local' ? localModel : undefined})});
      if (!response.ok) await read(response);
      if (!response.body) throw new Error('The provider returned no response.');
      let buffer = '', finished = false;
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        buffer += chunk;
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines.filter(Boolean)) {
          const event: ChatEvent = JSON.parse(line);
          if (event.error) throw new Error(event.error);
          if (event.done) finished = true;
          if (event.token) patch(item => ({text:item.text + (event.token ?? ''), status:''}));
          if (event.status) patch(() => ({status:event.status}));
          if (event.table) patch(() => ({table:event.table}));
          if (event.sources) patch(() => ({sources:event.sources}));
        }
      }
      if (!finished) throw new Error('The response was interrupted. Please try again.');
    } catch (err) { patch(() => ({error:(err instanceof Error ? err.message : 'Request failed.'),status:''})); }
    finally { setBusy(false); }
  }

  function dragFile(event: DragEvent<HTMLElement>) {
    return event.dataTransfer.types.includes('Files');
  }

  const library = <div className="sidebar-content">
    <div className="brand"><span className="mark"><BookOpen size={20}/></span> SourceDesk</div>
    <button className="new" disabled={busy} onClick={() => {setChat([]);setDraft('');setError('');setMobile(false);}}><Plus size={17}/> New chat</button>
    <div className="library-title">Library <m.span key={files.length} initial={reduceMotion ? false : {scale:.84}} animate={{scale:1}}
      transition={{type:'spring',stiffness:480,damping:22}}>{files.length}</m.span></div>
    <label className="select-all"><Checkbox aria-label="Select all" disabled={!files.length || busy}
      checked={ids.length > 0 && ids.length === files.length ? true : ids.length ? 'indeterminate' : false}
      onCheckedChange={value => setSelected(value === true ? files.map(file => file.id) : [])}/> Select all</label>
    <div className="files" aria-busy={connection === 'loading'}>
      {connection === 'loading' && <div className="skeletons" aria-label="Loading sources">{[0,1,2].map(index => <span key={index}/>)}</div>}
      <AnimatePresence initial={false}>{files.map(file => {
        const checked = selected.includes(file.id);
        const FileIcon = file.kind === 'url' ? Link2 : ['csv','tsv','xlsx'].includes(file.kind) ? Table2
          : ['db','sqlite','sqlite3'].includes(file.kind) ? Database : FileText;
        return <m.div className="source-row" key={file.id} initial={{height:0, opacity:0, x:reduceMotion ? 0 : -8}}
          animate={{height:'auto', opacity:1, x:0}} exit={{height:0, opacity:0}} transition={{duration:reduceMotion ? 0 : .32,ease}}>
          <div className={'file' + (checked ? '' : ' unselected')}>
            <label title={file.name}><Checkbox aria-label={file.name} checked={checked} disabled={busy}
              onCheckedChange={value => setSelected(items => value === true ? [...items, file.id] : items.filter(id => id !== file.id))}/>
              <FileIcon size={16}/><span>{file.name}</span></label>
            <button className="icon remove" aria-label={'Remove ' + file.name} disabled={busy} onClick={event => {
              removeTrigger.current = event.currentTarget;setRemoving(file);
            }}><X size={15}/></button>
          </div>
          {!!file.images?.length && <SourceImages images={file.images}/>}
        </m.div>;
      })}</AnimatePresence>
      {!files.length && connection !== 'loading' && <p className="library-empty">Upload files to start building your library.</p>}
    </div>
    <footer className="library-footer">
      <div className="active-files" aria-live="polite"><Check size={15}/> {ids.length} {ids.length === 1 ? 'source' : 'sources'} selected</div>
      <div className="local"><Database size={14}/> Local library</div>
    </footer>
  </div>;

  const hint = connection === 'loading' ? 'Opening your library?'
    : connection === 'offline' ? 'Connect to the SourceDesk server to add sources and ask questions.'
    : provider === 'local' ? (localModel ? 'Answers run through Ollama on this computer.' : 'Choose an installed local model to start.')
    : !providers[provider] ? 'Add a provider key in .env and restart the server.'
    : !ids.length ? 'Upload or select a source to send a question.'
    : 'Relevant excerpts and query results are sent to the selected provider.';

  return <MotionConfig reducedMotion="user"><LazyMotion features={domAnimation} strict><div className="shell"
    onDragOver={event => {if (dragFile(event)) event.preventDefault();}}
    onDrop={event => {if (dragFile(event)) event.preventDefault();}}>
    <aside className="sidebar" aria-label="Library">{library}</aside>
    <Drawer.Root open={mobile} onOpenChange={setMobile}>
      <Drawer.Portal>
        <Drawer.Overlay className="drawer-overlay"/>
        <Drawer.Content className="drawer-content" aria-describedby={undefined}
          onCloseAutoFocus={event => {
            event.preventDefault();
            document.getElementById('open-library')?.focus();
          }}>
          <Drawer.Title className="sr-only">Library</Drawer.Title>
          <Drawer.Close className="icon drawer-close" aria-label="Close library"><X size={18}/></Drawer.Close>
          {library}
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
    <RemoveDialog name={removing?.name} close={() => {
      setRemoving(null);
    }} confirm={() => {if (removing) void remove(removing.id);}}
      restoreFocus={() => removeTrigger.current?.focus()}/>
    <main
    onDragEnter={event => {
      if (!dragFile(event)) return;
      event.preventDefault();
      dragDepth.current += 1;
      setDragging(true);
    }}
    onDragOver={event => {
      if (!dragFile(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = busy || uploading ? 'none' : 'copy';
    }}
    onDragLeave={event => {
      if (!dragDepth.current) return;
      dragDepth.current -= 1;
      if (!dragDepth.current) setDragging(false);
    }}
    onDrop={event => {
      if (!dragFile(event)) return;
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      upload(Array.from(event.dataTransfer.files));
    }}>
      <AnimatePresence>{dragging && <m.div className="drop-overlay" role="status"
        initial={{opacity:0}} animate={{opacity:1}} exit={{opacity:0}} transition={quick}>
        <div className="drop-card"><CloudUpload size={33}/>
          <strong>{busy || uploading ? 'Wait for the current operation to finish' : 'Drop files here to upload'}</strong>
          {!(busy || uploading) && <span>PDF, DOCX, TXT, MD, CSV, TSV, XLSX or SQLite ? up to 25 MB</span>}
        </div>
      </m.div>}</AnimatePresence>
      <header>
        <button id="open-library" className="icon menu" aria-label="Open library" aria-expanded={mobile} onClick={() => setMobile(true)}><Menu size={21}/></button>
        <div className="provider-controls">
          {connection === 'offline' && <span className="preview-pill">Sample preview</span>}
          <Select label="AI provider" value={provider} disabled={busy}
            options={[
              {value:'openai',label:providers.openai ? 'OpenAI' : 'OpenAI ? setup required'},
              {value:'google',label:providers.google ? 'Gemini' : 'Gemini ? setup required'},
              {value:'local',label:'Local LLM'},
            ]}
            onValueChange={value => {
              setProvider(value as Provider);
              if (value === 'local') openLocalSetup();
              else setShowLocal(false);
            }}/>
          {provider === 'local' && <button className="result-toggle local-model-button" type="button" disabled={busy}
            onClick={openLocalSetup}>{localModel || 'Set up'}</button>}
        </div>
      </header>
      <div className={'thread' + (!chat.length ? ' empty' : '')}>
        {!chat.length ? <section className="welcome">
          <m.span className="hero-mark" initial={reduceMotion ? {opacity:0} : {opacity:0, scale:.72, rotate:-10}}
            animate={{opacity:1, scale:1, rotate:0}} transition={reduceMotion ? quick : {type:'spring', stiffness:240, damping:19}}><BookOpen size={36}/></m.span>
          <h1 aria-label="Ask your files.">{['Ask','your','files.'].map((word, index) => <span className="hero-word" key={word} aria-hidden="true">
            <m.span className={index === 2 ? 'italic' : ''} initial={{opacity:0,y:reduceMotion ? 0 : 28}}
              animate={{opacity:1,y:0}} transition={{...soft,delay:reduceMotion ? 0 : .07 * index}}>{word}</m.span>
          </span>)}</h1>
          <p>Upload documents or data, then ask a question.<br className="desktop-break"/> Follow the citations back to your sources.</p>
          <div className="examples">{examples.map(example => <button type="button" key={example} onClick={() => {setDraft(example);composer.current?.focus();}}>
            {example}<ArrowUpRight size={14}/></button>)}</div>
        </section> : <div className="messages">{chat.map((item,index) => {
          const streaming = busy && index === chat.length - 1 && item.role === 'assistant';
          return <m.article key={index} className={item.role} initial={{opacity:0,y:reduceMotion ? 0 : 6}} animate={{opacity:1,y:0}} transition={quick}>
            {item.role === 'assistant' && <span className="avatar"><BookOpen size={15}/></span>}
            <div className="message-content">
              {!!item.text && <div className={streaming && !item.status && !item.error ? 'answer streaming' : 'answer'}><Answer text={item.text}/></div>}
              <div aria-live="polite"><AnimatePresence mode="wait">{item.status && <m.div className="status" key={item.status}
                initial={{opacity:0}} animate={{opacity:1}} exit={{opacity:0}} transition={quick}>
                <span className="working-dots" aria-hidden="true"><i/><i/><i/></span><span>{item.status}</span>
              </m.div>}</AnimatePresence></div>
              {item.error && <ErrorBox>{item.error}</ErrorBox>}
              {item.galleries?.map(file => <section key={file.id}><strong>{file.name}</strong><SourceImages images={file.images ?? []} expanded/></section>)}
              {item.table && <QueryResult result={item.table}/>}
              {!!item.text && !!item.sources?.length && <Citations sources={item.sources}/>}
            </div>
          </m.article>;
        })}</div>}
        <div ref={bottom}/>
      </div>
      <div className="input-area">
        {showLocal && <section className="local-setup" aria-label="Local LLM setup">
          <div className="url-label"><strong>Local LLM setup</strong>
            <button type="button" className="icon" aria-label="Close Local LLM setup" onClick={() => setShowLocal(false)}><X size={16}/></button></div>
          {!loadingModels && modelError && <p className="local-detection" role="status">{modelError}</p>}
          {!loadingModels && modelError && !localModels.length && <ol className="local-steps">
            <li>
              <strong>Install Ollama</strong>
              <p>This setup detects models installed in Ollama. On Windows, run the installer, then start Ollama from the Start menu if needed.</p>
              <a href="https://ollama.com/download/windows" target="_blank" rel="noreferrer">Download Ollama for Windows</a>
            </li>
            <li>
              <strong>Download a model</strong>
              <p>Choose any local chat model supported by Ollama that fits your computer. If you already have one, skip this step.</p>
              <p>For example, to install Llama 3.2 3B, run this command in PowerShell and wait for it to finish.</p>
              <div className="model-command"><code>{ollamaInstallCommand}</code>
                <button type="button" className="result-toggle" onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(ollamaInstallCommand);
                    setCopyStatus('Copied.');
                  } catch {
                    setCopyStatus('Select the command text to copy it manually.');
                  }
                }}>Copy</button>
              </div>
              {copyStatus && <span role="status">{copyStatus}</span>}
            </li>
            <li>
              <strong>Connect to SourceDesk</strong>
              <p>Click Detect installed models, then choose your model from the list. No API key is needed.</p>
            </li>
          </ol>}
          <button type="button" className="result-toggle model-detect" disabled={loadingModels} onClick={detectModels}>
            {loadingModels && <span className="model-spinner" aria-hidden="true"/>}
            {loadingModels ? 'Looking for models?' : 'Detect installed models'}
          </button>
          {!loadingModels && !!localModels.length && <label>Use an installed model
            <select value={localModels.includes(localModel) ? localModel : ''} onChange={event => {
              const model = event.target.value;
              if (!model) return;
              setLocalModel(model);
              localStorage.setItem('sourcedesk.local-model', model);
              setShowLocal(false);
              setError('');
              composer.current?.focus();
            }}>
              <option value="" disabled>Choose a model</option>
              {localModels.map(model => <option key={model} value={model}>{model}</option>)}
            </select>
          </label>}
        </section>}
        {error && <ErrorBox>{error}</ErrorBox>}
        {attachUrl && <form className="url-form" onSubmit={addUrl}>
        <div className="url-label"><label htmlFor="source-url">Public URL</label>
          <button type="button" className="icon" aria-label="Close URL field" disabled={uploading}
            onClick={() => {setAttachUrl(false);setUrlError('');}}><X size={16}/></button></div>
        <input id="source-url" type="url" placeholder="https://example.com" autoFocus required maxLength={2048}
          value={url} disabled={uploading} onChange={event => setUrl(event.target.value)}/>
        {urlError && <ErrorBox>{urlError}</ErrorBox>}
        <button type="submit" className="upload" disabled={uploading || busy || !url.trim()}>{uploading ? 'Reading link?' : 'Add link'}</button>
      </form>}
        {uploading && !attachUrl && <p className="hint" role="status">Indexing files?</p>}
        <form className="composer" onSubmit={ask}>
          <div className="composer-attachments" onKeyDown={event => {
            if (event.key === 'Escape') {
              setAttachMenu(false);
              event.currentTarget.querySelector<HTMLButtonElement>('.attach')?.focus();
            }
          }}>
            <button type="button" className="icon attach" aria-label="Add attachment" aria-expanded={attachMenu}
              disabled={uploading || busy} onClick={() => setAttachMenu(open => !open)}><Plus size={20}/></button>
            {attachMenu && <div className="attachment-options">
              <button type="button" onClick={() => {setAttachMenu(false);picker.current?.click();}}><Upload size={16}/> Upload files</button>
              <button type="button" onClick={() => {setAttachMenu(false);setAttachUrl(true);}}><Link2 size={16}/> Attach URL</button>
            </div>}
          </div>
          <textarea ref={composer} aria-label="Question" placeholder="Ask a question about your files…" rows={1} maxLength={4000} value={draft}
            onChange={event => setDraft(event.target.value)} onKeyDown={event => {if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {event.preventDefault();event.currentTarget.form?.requestSubmit();}}}/>
          <m.button className="send" aria-label="Send question" disabled={!draft.trim() || busy || uploading || !ids.length}
            whileTap={reduceMotion ? undefined : {scale:.9}} transition={{type:'spring',stiffness:450,damping:22}}><ArrowUp size={19}/></m.button>
        </form>
        <div className="hint" aria-live="polite"><AnimatePresence mode="wait"><m.span key={hint}
          initial={{opacity:0}} animate={{opacity:1}} exit={{opacity:0}} transition={quick}>{hint}</m.span></AnimatePresence></div>
      </div>
      <input ref={picker} type="file" hidden multiple accept={fileTypes} onChange={event => {upload(Array.from(event.target.files ?? []));event.target.value='';}}/>
    </main>
  </div></LazyMotion></MotionConfig>;
}
createRoot(document.getElementById('root')!).render(<App/>);
