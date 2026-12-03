import { useState } from 'react'
import type { FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Download, Eye, FileText, FolderLock, Link2, Trash2, Upload } from 'lucide-react'
import { base, request } from './api'
import { AiDocumentReview } from './AiTools'
import { Brand, Dialog, Empty, SearchField, Status } from './ui'
import type { Entry, User } from './workspace'
import { labelDate } from './workspace'

type Version = { id: string; name: string; contentType: string; bytes: number; createdAt: string }
type Doc = { id: string; studentId: string; applicationId?: string; name: string; category: string; status: string; expiresAt: string | null; notes: string; versions: Version[] }
type Grant = { id: string; studentId: string; applicationId?: string; documentId?: string; studentFolderOnly: boolean; emailVerification: boolean; permission: string; expiresAt: string; revokedAt?: string; token?: string }
type Activity = { id: string; action: string; targetId?: string; createdAt: string }
type Comment = { id: string; authorName: string; body: string; createdAt: string }
const categories = ['Passport', 'Academic certificate', 'Mark sheet', 'Transcript', 'Language certificate', 'IELTS certificate', 'PTE certificate', 'TOEFL certificate', 'Resume / CV', 'Bank statement', 'Financial / sponsor document', 'Financial document', 'Sponsor document', 'Experience certificate', 'Offer letter', 'Admission letter', 'Visa document', 'Fee receipt', 'Other']
const accept = 'application/pdf,image/jpeg,image/png,image/webp'
const activityTime = (value: string) => new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))

function FilePreview({ file, onClose, viewOnly = false }: { file: { url: string; name: string; type: string }; onClose: () => void; viewOnly?: boolean }) {
  return <Dialog title={file.name} onClose={onClose}><div className="dialog-body file-preview">{file.type === 'application/pdf' ? <iframe title={file.name} src={viewOnly ? `${file.url}#toolbar=0&navpanes=0` : file.url} /> : <img src={file.url} alt={file.name} />}</div></Dialog>
}

export async function readFile(path: string, token: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers)
  if (token) headers.set('Authorization', `Bearer ${token}`)
  const response = await fetch(`${base}${path}`, { ...options, headers })
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message || 'Could not load the document')
  return response.blob()
}
export function download(blob: Blob, name: string) { const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000) }

export function Documents({ tab, token, entries, user, onNotice, initialStudent = '' }: { tab: string; token: string; entries: Entry[]; user: User; onNotice: (value: string) => void; initialStudent?: string }) {
  const cache = useQueryClient()
  const students = entries.filter(entry => entry.type === 'student')
  const applications = entries.filter(entry => entry.type === 'applications')
  const [student, setStudent] = useState(initialStudent)
  const [folder, setFolder] = useState('')
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('')
  const [upload, setUpload] = useState(false)
  const [share, setShare] = useState(false)
  const [copy, setCopy] = useState('')
  const [selected, setSelected] = useState('')
  const [preview, setPreview] = useState<{ url: string; name: string; type: string }>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleteId, setDeleteId] = useState('')
  const [activityLink, setActivityLink] = useState('')
  const documents = useQuery({ queryKey: ['vault', token], queryFn: () => request<Doc[]>('/api/documents', token), enabled: !!token })
  const links = useQuery({ queryKey: ['vault-links', token, student], queryFn: () => request<Grant[]>(`/api/documents/links?studentId=${encodeURIComponent(student)}`, token), enabled: !!token && !!student && tab === 'Shared links' })
  const activeDoc = documents.data?.find(doc => doc.id === selected)
  const categoryOptions = [...new Set([...categories, ...(documents.data || []).map(doc => doc.category)])]
  const activity = useQuery({ queryKey: ['vault-activity', token, selected], queryFn: () => request<{ id: string; action: string; createdAt: string }[]>(`/api/documents/${selected}/activity`, token), enabled: !!activeDoc })
  const refresh = () => { void cache.invalidateQueries({ queryKey: ['vault', token] }); void cache.invalidateQueries({ queryKey: ['vault-links', token] }); void cache.invalidateQueries({ queryKey: ['vault-activity', token] }) }
  const execute = async (action: () => Promise<void>) => { setBusy(true); setError(''); try { await action(); refresh() } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not complete the document action') } finally { setBusy(false) } }
  const show = (doc: Doc, version: Version, save = false) => void execute(async () => {
    const blob = await readFile(`/api/documents/${doc.id}/versions/${version.id}${save ? '?download=1' : ''}`, token)
    if (save) download(blob, doc.name)
    else { setSelected(''); setPreview({ url: URL.createObjectURL(blob), name: doc.name, type: version.contentType }) }
  })
  const filtered = (documents.data || []).filter(doc => (!student || doc.studentId === student) && (!folder || (folder === 'general' ? !doc.applicationId : doc.applicationId === folder)) && (!filter || doc.status === filter) && `${doc.name} ${doc.category}`.toLowerCase().includes(search.toLowerCase()))
  const onUpload = (studentId: string, applicationId: string, category: string, files: File[]) => void execute(async () => {
    const failed: string[] = []; let success = 0
    for (const file of files) {
      const payload = new FormData(); payload.append('studentId', studentId); payload.append('applicationId', applicationId); payload.append('category', category); payload.append('file', file)
      try { await request('/api/documents', token, { method: 'POST', body: payload }); success++ }
      catch (cause) { failed.push(`${file.name} · ${cause instanceof Error ? cause.message : 'Upload failed'}`) }
    }
    if (success > 0) { refresh(); onNotice(`${success} ${success === 1 ? 'document' : 'documents'} uploaded`) }
    if (failed.length) throw new Error(failed.join('\n'))
    setUpload(false)
  })
  const createGrant = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const form = new FormData(event.currentTarget)
    void execute(async () => {
      const scope = String(form.get('scope') || '')
      const grant = await request<Grant>('/api/documents/links', token, { method: 'POST', body: JSON.stringify({ studentId: student, applicationId: scope.startsWith('application:') ? scope.slice(12) : undefined, documentId: scope.startsWith('document:') ? scope.slice(9) : undefined, permission: form.get('permission'), hours: Number(form.get('hours')), password: form.get('password') || undefined, recipientEmail: form.get('recipientEmail') || undefined }) })
      setCopy(`${location.origin}/share/${grant.token}`); onNotice('Share link created')
    })
  }
  if (!token) return <section className="glass-card"><Empty title="Document vault" description="Sign in to your workspace to upload, verify, and share encrypted documents." icon={<FolderLock size={23} />} /></section>
  if (tab === 'Checklists') return <Checklists entries={entries} documents={documents.data ?? []} loading={documents.isLoading} error={documents.error?.message} />
  return <section className="glass-card register">
    <div className="register-tools"><select aria-label="Student folder" value={student} onChange={event => { setStudent(event.target.value); setFolder('') }}><option value="">{tab === 'Shared links' ? 'Select a student' : 'All student folders'}</option>{students.map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select>{tab === 'Vault' && <>{student && <select aria-label="Application folder" value={folder} onChange={event => setFolder(event.target.value)}><option value="">All folders</option><option value="general">General student folder</option>{applications.filter(entry => entry.data.studentId === student).map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select>}<SearchField value={search} onChange={setSearch} placeholder="Search documents" /><select className="compact" value={filter} aria-label="Verification status" onChange={event => setFilter(event.target.value)}><option value="">All statuses</option><option>Pending review</option><option>Verified</option><option>Rejected</option></select></>}<div className="spacer" />{tab === 'Vault' ? <button className="button primary" disabled={!students.length} onClick={() => { setError(''); setUpload(true) }}><Upload size={17} /> Upload documents</button> : <button className="button primary" disabled={!student} onClick={() => { setError(''); setCopy(''); setShare(true) }}><Link2 size={17} /> Create share link</button>}</div>
    {error && !upload && !share && !activeDoc && !deleteId && <p className="inline-error register-footnote" role="alert">{error}</p>}
    {tab === 'Vault' ? documents.isError ? <p className="inline-error register-footnote">{documents.error.message}</p> : documents.isLoading ? <p className="quiet">Loading documents…</p> : filtered.length ? <div className="table-scroll"><table><thead><tr><th>Document</th><th>Student</th><th>Folder</th><th>Category</th><th>Verification</th><th>Expiry</th><th>Actions</th></tr></thead><tbody>{filtered.map(doc => <tr key={doc.id}><td><button className="row-link" onClick={() => { setError(''); setSelected(doc.id) }}><FileText size={17} />{doc.name}</button></td><td>{students.find(entry => entry.id === doc.studentId)?.title || 'Student'}</td><td>{applications.find(entry => entry.id === doc.applicationId)?.title || 'General'}</td><td>{doc.category}</td><td><Status value={doc.status} /></td><td>{doc.expiresAt ? labelDate(doc.expiresAt) : '—'}</td><td>{doc.versions[0] && <><button className="icon-button" aria-label={`Preview ${doc.name}`} disabled={busy} onClick={() => show(doc, doc.versions[0])}><Eye size={17} /></button><button className="icon-button" aria-label={`Download ${doc.name}`} disabled={busy} onClick={() => show(doc, doc.versions[0], true)}><Download size={17} /></button></>}</td></tr>)}</tbody></table></div> : <Empty title="No matching documents" description={students.length ? 'Upload files to a student folder to get started.' : 'Add a student before uploading documents.'} icon={<FolderLock size={23} />} /> : !student ? <Empty title="Choose a student folder" description="Select a student to view, create, or revoke their sharing links." icon={<Link2 size={23} />} /> : links.isError ? <p className="inline-error register-footnote">{links.error.message}</p> : links.data?.length ? <div className="table-scroll"><table><thead><tr><th>Folder or document</th><th>Permission</th><th>Expiry</th><th>Status</th><th>Actions</th></tr></thead><tbody>{links.data.map(link => <tr key={link.id}><td>{link.documentId ? documents.data?.find(doc => doc.id === link.documentId)?.name || 'Single document' : link.applicationId ? applications.find(entry => entry.id === link.applicationId)?.title || 'Application folder' : link.studentFolderOnly ? 'General student folder' : 'All student folders'}</td><td>{link.permission}{link.emailVerification && ' · Email code'}</td><td>{labelDate(link.expiresAt)}</td><td><Status value={link.revokedAt ? 'Revoked' : new Date(link.expiresAt) <= new Date() ? 'Expired' : 'Active'} /></td><td><button className="button secondary" onClick={() => setActivityLink(link.id)}>Activity</button>{!link.revokedAt && <button className="button secondary" onClick={() => void execute(async () => { await request(`/api/documents/links/${link.id}`, token, { method: 'DELETE' }); onNotice('Link revoked') })} disabled={busy}>Revoke</button>}</td></tr>)}</tbody></table></div> : <Empty title={links.isLoading ? 'Loading links…' : 'No links for this student'} />}
    {upload && <UploadDialog students={students} applications={applications} initialStudent={student} initialApplication={folder === 'general' ? '' : folder} onClose={() => setUpload(false)} onUpload={onUpload} busy={busy} error={error} />}
    {share && <Dialog title="Share documents" description="Create an expiring link for a student, university, or vendor." onClose={() => setShare(false)}><form onSubmit={createGrant}><div className="dialog-body field-grid">{copy ? <label className="full-field">Share link<input type="text" readOnly value={copy} onFocus={event => event.currentTarget.select()} /></label> : <><label>Permission<select name="permission"><option value="upload">Upload only</option><option value="view">View only</option><option value="download">Download</option></select></label><label>Expires in hours<input type="number" name="hours" min={1} max={720} defaultValue={72} required /></label><label>Folder or document<select name="scope"><option value="">General student folder</option><optgroup label="Application folders">{applications.filter(entry => entry.data.studentId === student).map(entry => <option key={entry.id} value={'application:' + entry.id}>{entry.title}</option>)}</optgroup><optgroup label="Individual documents">{(documents.data || []).filter(doc => doc.studentId === student).map(doc => <option key={doc.id} value={'document:' + doc.id}>{doc.name}</option>)}</optgroup></select></label><label>Recipient email for a one-time code<input name="recipientEmail" type="email" maxLength={254} /></label><label>Link password (optional)<input type="password" autoComplete="new-password" name="password" minLength={8} maxLength={100} /></label></>}</div>{error && <p className="inline-error dialog-error">{error}</p>}<footer className="dialog-footer"><button className="button secondary" type="button" onClick={() => setShare(false)}>Done</button>{copy ? <button type="button" className="button primary" onClick={() => void navigator.clipboard.writeText(copy).then(() => onNotice('Link copied')).catch(() => onNotice('Select the link to copy it'))}><Copy size={16} /> Copy link</button> : <button className="button primary" disabled={busy}>Create link</button>}</footer></form></Dialog>}
    {activeDoc && <Dialog title={activeDoc.name} description={`Student document · ${activeDoc.category}`} onClose={() => setSelected('')}><form onSubmit={event => { event.preventDefault(); const values = Object.fromEntries(new FormData(event.currentTarget)); void execute(async () => { await request(`/api/documents/${activeDoc.id}`, token, { method: 'PATCH', body: JSON.stringify(values) }); setSelected(''); onNotice('Document updated') }) }}><div className="dialog-body"><div className="field-grid"><label>Name<input name="name" defaultValue={activeDoc.name} required maxLength={160} /></label><label>Category<input name="category" list="vault-categories" defaultValue={activeDoc.category} required maxLength={80} /></label><label>Expiry date<input type="date" name="expiresAt" defaultValue={activeDoc.expiresAt?.slice(0, 10) || ''} /></label><label>Verification<select name="status" disabled={user.role === 'CALLER'} defaultValue={activeDoc.status}><option>Pending review</option><option>Verified</option><option>Rejected</option></select></label><label className="full-field">Internal notes<textarea name="notes" defaultValue={activeDoc.notes} rows={3} /></label></div><h3 className="dialog-subheading">Version history</h3><ul className="timeline">{activeDoc.versions.map((version, index) => <li key={version.id}><b>{index === 0 ? 'Current version' : `Version ${activeDoc.versions.length - index}`} · {labelDate(version.createdAt)}</b><span><button type="button" className="text-button" onClick={() => show(activeDoc, version)}><Eye size={16} /> View</button> · <button type="button" className="text-button" onClick={() => show(activeDoc, version, true)}><Download size={16} /> Download</button></span></li>)}</ul><label className="replace-file">Replace file<input type="file" accept={accept} onChange={event => { const file = event.target.files?.[0]; if (file) void execute(async () => { const payload = new FormData(); payload.append('file', file); await request(`/api/documents/${activeDoc.id}/versions`, token, { method: 'POST', body: payload }); onNotice('New version uploaded') }) }} /></label>{activity.data?.length ? <><h3 className="dialog-subheading">Activity</h3><ul className="timeline">{activity.data.slice(0, 6).map(event => <li key={event.id}><b>{event.action}</b><span>{labelDate(event.createdAt)}</span></li>)}</ul></> : null}</div>{error && <p className="inline-error dialog-error" role="alert">{error}</p>}<footer className="dialog-footer">{user.role !== 'CALLER' && <button type="button" className="button danger" onClick={() => { setDeleteId(activeDoc.id); setSelected('') }}><Trash2 size={16} /> Delete</button>}<div className="spacer" /><button type="button" className="button secondary" onClick={() => setSelected('')}>Close</button><button className="button primary" disabled={busy}>Save changes</button></footer></form><DocumentComments key={activeDoc.id} documentId={activeDoc.id} token={token} onComment={refresh} />{!user.accessRestrictions?.includes('ai') && <AiDocumentReview key={activeDoc.id} id={activeDoc.id} token={token} />}</Dialog>}
    <datalist id="vault-categories">{categoryOptions.map(category => <option key={category} value={category} />)}</datalist>
    {activityLink && <LinkActivity key={activityLink} id={activityLink} documents={documents.data || []} token={token} onClose={() => setActivityLink('')} />}
    {deleteId && <Dialog title="Delete this document?" description="This removes the file from the vault and external document links." onClose={() => setDeleteId('')}>{error && <p className="inline-error dialog-error">{error}</p>}<footer className="dialog-footer"><button className="button secondary" onClick={() => setDeleteId('')}>Cancel</button><button className="button danger" disabled={busy} onClick={() => void execute(async () => { await request(`/api/documents/${deleteId}`, token, { method: 'DELETE' }); setDeleteId(''); onNotice('Document deleted') })}>Delete document</button></footer></Dialog>}
    {preview && <FilePreview file={preview} onClose={() => { URL.revokeObjectURL(preview.url); setPreview(undefined) }} />}
  </section>
}

function DocumentComments({ documentId, token, onComment }: { documentId: string; token: string; onComment: () => void }) {
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const path = `/api/documents/${documentId}/comments`
  const comments = useQuery({ queryKey: ['vault-comments', token, documentId], queryFn: () => request<Comment[]>(path, token) })
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    setSaving(true)
    try {
      await request(path, token, { method: 'POST', body: JSON.stringify({ body: draft }) })
      setDraft('')
      void comments.refetch()
      onComment()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not post comment') }
    finally { setSaving(false) }
  }
  return <div className="dialog-body">
    <h3 className="dialog-subheading">Internal comments</h3>
    {comments.error && <p role="alert" className="inline-error">{comments.error.message}</p>}
    {!!comments.data?.length && <ul className="timeline">{comments.data.map(comment => <li key={comment.id}>
      <b>{comment.authorName} · {activityTime(comment.createdAt)}</b>
      <span className="document-comment">{comment.body}</span>
    </li>)}</ul>}
    <form onSubmit={event => void save(event)}>
      <label>New comment<textarea value={draft} onChange={event => setDraft(event.target.value)} rows={3} maxLength={4000} required /></label>
      {error && <p role="alert" className="inline-error">{error}</p>}
      <button className="button secondary" disabled={saving || !draft.trim()}>Post comment</button>
    </form>
  </div>
}

function LinkActivity({ id, documents, token, onClose }: { id: string; documents: Doc[]; token: string; onClose: () => void }) {
  const [earlier, setEarlier] = useState<Activity[]>([])
  const [cursor, setCursor] = useState('')
  const query = useQuery({ queryKey: ['vault-link-activity', token, id, cursor], queryFn: () => request<{ items: Activity[]; next: string | null }>(`/api/documents/links/${id}/activity${cursor ? `?before=${encodeURIComponent(cursor)}` : ''}`, token) })
  const items = [...earlier, ...(query.data?.items || [])]
  return <Dialog title="Share link activity" onClose={onClose}><div className="dialog-body">
    {query.error && <p className="inline-error" role="alert">{query.error.message}</p>}
    {items.length > 0 && <ul className="timeline">{items.map(event => <li key={event.id}>
      <b>{event.action}{event.targetId && ` · ${documents.find(doc => doc.id === event.targetId)?.name || 'Document'}`}</b>
      <span>{activityTime(event.createdAt)}</span>
    </li>)}</ul>}
    {query.isPending && <p className="quiet">Loading activity…</p>}
    {query.isSuccess && !items.length && <p className="quiet">No activity yet.</p>}
    {query.data?.next && <button className="button secondary" onClick={() => {
      if (query.data?.next) { setEarlier(items); setCursor(query.data.next) }
    }}>Load earlier activity</button>}
  </div></Dialog>
}

function Checklists({ entries, documents, loading, error }: { entries: Entry[]; documents: Doc[]; loading: boolean; error?: string }) {
  const cases = entries.filter(entry => ['applications', 'visa-tracker'].includes(entry.type) && typeof entry.data.checklist === 'string' && entry.data.checklist.trim());
  const [selected, setSelected] = useState('');
  const current = cases.find(entry => entry.id === selected) ?? cases[0];
  const checklist = typeof current?.data.checklist === 'string' ? current.data.checklist.split(/\r?\n/).map(line => line.replace(/^[-*]\s+/, '').trim()).filter(Boolean) : [];
  const rows = [...new Set(checklist)].map(name => {
    const applicationId = current.type === 'applications' ? current.id : current.data.applicationId;
    const matches = documents.filter(doc => doc.studentId === current.data.studentId && (!doc.applicationId || doc.applicationId === applicationId) && doc.category.trim().toLowerCase() === name.toLowerCase());
    const verified = matches.find(doc => doc.status === 'Verified' && (!doc.expiresAt || new Date(doc.expiresAt) > new Date()));
    const status = verified ? 'Verified' : matches.some(doc => doc.expiresAt && new Date(doc.expiresAt) <= new Date()) ? 'Expired' : matches[0]?.status || 'Missing';
    return { name, status, document: verified?.name || matches[0]?.name || '—' };
  });
  return <section className="glass-card register"><div className="register-tools"><select aria-label="Application or visa checklist" value={current?.id || ''} onChange={event => setSelected(event.target.value)}>{!cases.length && <option value="">No checklists available</option>}{cases.map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select></div>{error ? <p className="inline-error register-footnote">{error}</p> : loading ? <p className="quiet">Loading verification status…</p> : rows.length ? <div className="table-scroll"><table><thead><tr><th>Required document category</th><th>Uploaded document</th><th>Status</th></tr></thead><tbody>{rows.map(row => <tr key={row.name}><td>{row.name}</td><td>{row.document}</td><td><Status value={row.status} /></td></tr>)}</tbody></table></div> : <Empty title="No document checklists yet" description="Add required document categories, one per line, in an application or visa case." icon={<FileText size={22} />} />}</section>
}

function UploadDialog({ students, applications, initialStudent, initialApplication, onClose, onUpload, busy, error }: { students: Entry[]; applications: Entry[]; initialStudent: string; initialApplication: string; onClose: () => void; onUpload: (student: string, application: string, category: string, files: File[]) => void; busy: boolean; error: string }) {
  const [student, setStudent] = useState(initialStudent || students[0]?.id || '')
  const [application, setApplication] = useState(initialApplication)
  const [files, setFiles] = useState<File[]>([])
  const [category, setCategory] = useState(categories[0])
  return <Dialog title="Upload documents" description="PDF, PNG, JPEG, and WebP files up to 15 MB each." onClose={onClose}><form onSubmit={event => { event.preventDefault(); onUpload(student, application, category, files) }}><div className="dialog-body field-grid"><label>Student<select required value={student} onChange={event => { setStudent(event.target.value); setApplication('') }}>{students.map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select></label><label>Application<select value={application} onChange={event => setApplication(event.target.value)}><option value="">Student folder only</option>{applications.filter(entry => entry.data.studentId === student).map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select></label><label className="full-field">Category<input list="vault-categories" value={category} maxLength={80} onChange={event => setCategory(event.target.value)} required /></label><label className="upload-zone full-field" onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); if (!busy) setFiles(Array.from(event.dataTransfer.files).slice(0, 20)) }}><Upload size={22} />Drop files here or choose from your device<input type="file" multiple accept={accept} disabled={busy} onChange={event => setFiles(Array.from(event.target.files || []).slice(0, 20))} /></label>{files.length > 0 && <p className="full-field quiet">{files.map(file => file.name).join(' · ')}</p>}</div>{error && <p className="inline-error dialog-error" role="alert">{error}</p>}<footer className="dialog-footer"><button type="button" className="button secondary" onClick={onClose} disabled={busy}>Cancel</button><button className="button primary" disabled={busy || !files.length || !student}>{busy ? 'Uploading…' : `Upload ${files.length || ''}`}</button></footer></form></Dialog>
}

type SharedAccess = { permission: string; items: Pick<Doc, 'id' | 'name' | 'category' | 'versions'>[] }
type SharedFile = { url: string; name: string; type: string }

export function PublicDocuments({ token }: { token: string }) {
  const [password, setPassword] = useState('')
  const [access, setAccess] = useState<SharedAccess>()
  const [proof, setProof] = useState('')
  const [needsCode, setNeedsCode] = useState(false)
  const [codeSent, setCodeSent] = useState(false)
  const [code, setCode] = useState('')
  const [category, setCategory] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<SharedFile>()
  const path = `/public/documents/${encodeURIComponent(token)}`

  const submit = (action: () => Promise<void>) => {
    setMessage('')
    setBusy(true)
    void action().catch((cause: unknown) => setMessage(cause instanceof Error ? cause.message : 'Request failed')).finally(() => setBusy(false))
  }
  const open = async (accessToken = '') => {
    const result = await request<SharedAccess | { verificationRequired: true }>(path, '', { method: 'POST', body: JSON.stringify({ password, access: accessToken }) })
    if ('verificationRequired' in result) setNeedsCode(true)
    else {
      setProof(accessToken)
      setAccess(result)
      setNeedsCode(false)
    }
  }
  const sendCode = () => submit(async () => {
    await request(`${path}/code`, '', { method: 'POST', body: JSON.stringify({ password }) })
    setCodeSent(true)
    setMessage('Check your email for the verification code.')
  })
  const verify = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    submit(async () => {
      const result = await request<{ access: string }>(`${path}/verify`, '', { method: 'POST', body: JSON.stringify({ password, code }) })
      await open(result.access)
    })
  }
  const upload = (file: File) => submit(async () => {
    const form = new FormData()
    form.append('file', file)
    form.append('password', password)
    form.append('access', proof)
    form.append('category', category)
    await request(`${path}/upload`, '', { method: 'POST', body: form })
    setMessage('Document uploaded')
  })
  const read = (doc: SharedAccess['items'][number], version: Version) => submit(async () => {
    const blob = await readFile(`${path}/files/${version.id}`, '', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password, access: proof }) })
    if (access?.permission === 'download') download(blob, doc.name)
    else setPreview({ url: URL.createObjectURL(blob), name: doc.name, type: version.contentType })
  })

  return <main className="public-page">
    <section className="glass-card">
      <Brand /><h1>Shared documents</h1>
      {!access && !needsCode && <form onSubmit={event => { event.preventDefault(); submit(() => open()) }}>
        <label>Link password (if provided)<input type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="off" maxLength={100} /></label>
        <button className="button primary" disabled={busy}>Open shared folder</button>
      </form>}
      {needsCode && <form onSubmit={verify}>
        <p className="quiet">Verify access using the email address chosen by the sender.</p>
        {codeSent && <label>Verification code<input value={code} onChange={event => setCode(event.target.value)} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></label>}
        {codeSent && <button className="button primary" disabled={busy}>Verify code</button>}
        <button type="button" className="button secondary" disabled={busy} onClick={sendCode}>{codeSent ? 'Send a new code' : 'Send verification code'}</button>
      </form>}
      {access?.permission === 'upload' && <>
        <label>Document category<select value={category} onChange={event => setCategory(event.target.value)}><option value="">Choose a category</option>{categories.map(item => <option key={item}>{item}</option>)}</select></label>
        <label className="upload-zone"><Upload size={23} />Upload a document<input type="file" accept={accept} disabled={busy || !category} onChange={event => { const file = event.target.files?.[0]; if (file) upload(file); event.target.value = '' }} /></label>
      </>}
      {access && access.permission !== 'upload' && (access.items.length ? <ul className="timeline">{access.items.map(doc => <li key={doc.id}>
        <b>{doc.name}</b>
        {doc.versions[0] && <button className="button secondary" disabled={busy} onClick={() => read(doc, doc.versions[0])}>{access.permission === 'download' ? 'Download' : 'View'}</button>}
      </li>)}</ul> : <Empty title="No documents in this folder" />)}
      {proof && <button className="text-button" disabled={busy} onClick={() => { setAccess(undefined); setProof(''); setCode(''); setCodeSent(false); setMessage('') }}>Reopen link</button>}
      {message && <p className="notice" role="status">{message}</p>}
    </section>
    {preview && <FilePreview viewOnly file={preview} onClose={() => { URL.revokeObjectURL(preview.url); setPreview(undefined) }} />}
  </main>
}
