import { useState } from "react";
import { useAction, useFeltKit, useMutation, useQuery } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { ago, Empty, Failure, Field, go, Loading, Modal, PageHead, Status, useRun } from "../ui";

export function Knowledge({ id }: { id?: string }) {
  const collections = useQuery(api.knowledge.listCollections, {});
  const [creating, setCreating] = useState(false);
  if (!collections) return <Loading />;
  const current = collections.find((c) => c.id === id);
  if (current) return <Collection c={current} />;
  return (
    <div className="page">
      <PageHead title="Knowledge" subtitle="Documents you connect, organised in collections. Agents and conversations retrieve from the collections you give them, and every answer shows what was retrieved and why." actions={<button className="btn primary" onClick={() => setCreating(true)}>New collection</button>} />
      {collections.length === 0 ? (
        <div className="panel"><Empty title="No knowledge yet" action={<button className="btn primary" onClick={() => setCreating(true)}>Create a collection</button>}>Add text, Markdown, CSV, JSON or HTML documents. Retrieval works without any embeddings provider; connect one for semantic search.</Empty></div>
      ) : (
        <div className="grid2">
          {collections.map((c) => (
            <button key={c.id} className="card click" onClick={() => go(`knowledge/${c.id}`)}>
              <div className="spread"><h2>{c.name}</h2><span className="badge">{c.documents} docs</span></div>
              <p className="small muted">{c.description || "No description."}</p>
              <div className="row tiny">{c.embeddingProviderId ? <span className="badge know">semantic + lexical</span> : <span className="badge">lexical</span>}{c.projectId ? <span className="badge">project</span> : null}</div>
            </button>
          ))}
        </div>
      )}
      {creating ? <NewCollection onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

function NewCollection({ onClose }: { onClose(): void }) {
  const create = useMutation(api.knowledge.createCollection);
  const providers = useQuery(api.providers.list, {});
  const projects = useQuery(api.settings.listProjects, {});
  const [f, setF] = useState({ name: "", description: "", projectId: "", embeddingProviderId: "" });
  const { busy, error, run } = useRun();
  const embedders = (providers ?? []).filter((p) => p.embeddingModel);
  return (
    <Modal title="New collection" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.name.trim()} onClick={() => run(async () => { const { id } = await create({ name: f.name, description: f.description, ...(f.projectId ? { projectId: f.projectId } : {}), ...(f.embeddingProviderId ? { embeddingProviderId: f.embeddingProviderId } : {}) }); onClose(); go(`knowledge/${id}`); })}>Create</button></>}>
      <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Description"><input className="input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      <Field label="Semantic search" hint={embedders.length ? "Embeddings are made with this provider's embeddings model and your key." : "Set an embeddings model on a provider (Connections) to enable semantic search. Lexical search always works."}>
        <select className="input" value={f.embeddingProviderId} onChange={(e) => setF({ ...f, embeddingProviderId: e.target.value })} disabled={!embedders.length}><option value="">Lexical only</option>{embedders.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.embeddingModel}</option>)}</select>
      </Field>
      {projects?.length ? <Field label="Project" hint="Only that project's conversations and agents may use it."><select className="input" value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}><option value="">Whole workspace</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field> : null}
      <Failure error={error} />
    </Modal>
  );
}

function Collection({ c }: { c: { id: string; name: string; description: string; embeddingProviderId: string | null; projectId: string | null } }) {
  const docs = useQuery(api.knowledge.listDocuments, { collectionId: c.id });
  const client = useFeltKit();
  const uploadLink = useMutation(api.knowledge.uploadLink);
  const addFile = useMutation(api.knowledge.addFile);
  const addText = useMutation(api.knowledge.addText);
  const removeDoc = useMutation(api.knowledge.removeDocument);
  const removeCollection = useMutation(api.knowledge.removeCollection);
  const tryIt = useAction(api.knowledge.tryRetrieve);
  const [paste, setPaste] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const up = useRun();
  const upload = (files: FileList) =>
    up.run(async () => {
      for (const file of Array.from(files)) {
        const type = file.type || (file.name.endsWith(".md") ? "text/markdown" : file.name.endsWith(".csv") ? "text/csv" : file.name.endsWith(".json") ? "application/json" : "text/plain");
        const link = await uploadLink({ collectionId: c.id, name: file.name, contentType: type });
        const stored = await client.uploadFile(link, file, { name: file.name, contentType: type });
        await addFile({ collectionId: c.id, fileId: stored.id });
      }
    });
  const [found, setFound] = useState<any>(null);
  return (
    <div className="page">
      <PageHead title={c.name} subtitle={c.description || (c.embeddingProviderId ? "Semantic and lexical retrieval." : "Lexical retrieval.")} actions={<><a className="btn ghost" href="#/knowledge">All collections</a><label className="btn primary" style={{ cursor: "pointer" }}>Upload<input type="file" multiple hidden accept=".txt,.md,.csv,.json,.html,text/*,application/json" onChange={(e) => { if (e.target.files?.length) void upload(e.target.files); e.target.value = ""; }} /></label><button className="btn" onClick={() => setPaste(true)}>Paste text</button></>} />
      <Failure error={up.error} />
      {up.busy ? <div className="notice">Uploading…</div> : null}
      <div className="panel">
        <div className="panel-head"><h2>Documents</h2><span className="small muted">Ingestion runs in the background: chunked, indexed{c.embeddingProviderId ? ", embedded" : ""}.</span></div>
        {!docs ? <Loading /> : docs.length === 0 ? <Empty title="No documents yet">Upload files or paste text.</Empty> : (
          <table className="t">
            <thead><tr><th>Document</th><th>Status</th><th>Chunks</th><th>Version</th><th>Added</th><th /></tr></thead>
            <tbody>
              {docs.map((d) => (
                <tr key={d.id}>
                  <td><div style={{ fontWeight: 600 }}>{d.name}</div>{d.tags.length ? <div className="row tiny">{d.tags.map((t: string) => <span key={t} className="badge">{t}</span>)}</div> : null}{d.error ? <div className="tiny" style={{ color: "var(--danger)" }}>{d.error}</div> : null}</td>
                  <td><Status status={d.status} />{d.semantic ? <span className="badge know" style={{ marginLeft: 4 }}>semantic</span> : null}</td>
                  <td>{d.chunks}</td>
                  <td>v{d.version}</td>
                  <td className="muted">{ago(d.createdAt)}</td>
                  <td><div className="row"><button className="btn small" onClick={() => setViewing(d.id)}>Chunks</button><button className="btn small danger" onClick={() => confirm(`Remove ${d.name}?`) && void removeDoc({ id: d.id })}>Remove</button></div></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="panel panel-pad stack">
        <h2>Try retrieval</h2>
        <p className="small muted">The same retrieval a conversation uses: scores, and whether each passage matched by words (lexical), meaning (semantic), or both (hybrid).</p>
        <form className="row" onSubmit={(e) => { e.preventDefault(); if (query.trim()) void tryIt.run({ query, collectionIds: [c.id], ...(c.projectId ? { projectId: c.projectId } : {}) }).then(setFound, () => setFound(null)); }}>
          <input className="input grow" placeholder="Ask something the documents should answer" value={query} onChange={(e) => setQuery(e.target.value)} />
          <button className="btn" disabled={tryIt.running}>Search</button>
        </form>
        <Failure error={tryIt.error} />
        <Results value={found} running={tryIt.running} />
      </div>
      <div><button className="btn small danger" onClick={() => confirm(`Delete the collection ${c.name} and all its documents?`) && void removeCollection({ id: c.id }).then(() => go("knowledge"))}>Delete collection</button></div>
      {paste ? <PasteText collectionId={c.id} onClose={() => setPaste(false)} add={addText} /> : null}
      {viewing ? <Chunks documentId={viewing} onClose={() => setViewing(null)} /> : null}
    </div>
  );
}

function Results({ value, running }: { value: any; running: boolean }) {
  if (running) return <Loading label="Searching" />;
  if (!value) return null;
  if (!value.results.length) return <p className="small muted">Nothing matched well enough. Lexical search matches the documents' words; to match by meaning ("money back" for "refund"), give this collection an embeddings provider.</p>;
  return (
    <div className="stack tight">
      {value.results.map((x: any) => (
        <div key={x.chunkId} className="source">
          <div className="spread"><strong className="small">{x.document} §{x.index + 1}</strong><span className="tiny muted">{x.method} · {x.score.toFixed(3)}{x.lexical !== null ? ` · lexical ${x.lexical}` : ""}{x.semantic !== null ? ` · semantic ${x.semantic}` : ""}</span></div>
          <div className="tiny ink2">{x.excerpt}</div>
        </div>
      ))}
    </div>
  );
}

function PasteText({ collectionId, onClose, add }: { collectionId: string; onClose(): void; add: (args: any) => Promise<unknown> }) {
  const [name, setName] = useState("notes.md");
  const [text, setText] = useState("");
  const [tags, setTags] = useState("");
  const { busy, error, run } = useRun();
  return (
    <Modal title="Add text" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !text.trim() || !name.trim()} onClick={() => run(async () => { await add({ collectionId, name, text, tags: tags.split(",").map((t) => t.trim()).filter(Boolean) }); onClose(); })}>Add</button></>}>
      <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="Text"><textarea className="input" rows={10} value={text} onChange={(e) => setText(e.target.value)} /></Field>
      <Field label="Tags" hint="Comma-separated; retrieval can filter by them."><input className="input" value={tags} onChange={(e) => setTags(e.target.value)} /></Field>
      <Failure error={error} />
    </Modal>
  );
}

function Chunks({ documentId, onClose }: { documentId: string; onClose(): void }) {
  const chunks = useQuery(api.knowledge.documentChunks, { documentId });
  return (
    <Modal title="Chunks" onClose={onClose}>
      {!chunks ? <Loading /> : chunks.map((c) => (
        <div key={c.id} className="source"><div className="spread"><strong className="tiny">§{c.index + 1}</strong>{c.semantic ? <span className="badge know">semantic</span> : <span className="badge">lexical</span>}</div><div className="small">{c.text}</div></div>
      ))}
    </Modal>
  );
}
