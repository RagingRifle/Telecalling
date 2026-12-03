import * as DialogPrimitive from '@radix-ui/react-dialog'
import { ArrowDownRight, ArrowUpRight, Box, ChevronLeft, ChevronRight, Search, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { initials } from './workspace'

export function Mark() { return <span className="brand-mark" aria-hidden="true"><span /><span /><span /><span /></span> }
export function Brand() { return <span className="brand"><Mark /><span>CRM</span></span> }
export function Avatar({ name, tint = 0 }: { name: string; tint?: number }) { return <span className={`avatar tint-${tint % 5}`} aria-hidden="true">{initials(name)}</span> }
export function Status({ value }: { value: string }) {
  const tone = /lost|reject|declin|expired|fail|cancel|void|absent|revoked|deactivated|inactive/i.test(value) ? 'red' : /new|draft|queued|to do|paused|pending|requested|ready for review/i.test(value) ? 'yellow' : /converted|completed|^paid$|accepted|enrolled|approved|^active$|ready|verified|received|admitted|sent|published|checked out/i.test(value) ? 'green' : 'blue'
  return <span className={`status ${tone}`}><span />{value || 'Unspecified'}</span>
}
export function Dialog({ title, description, children, onClose, wide }: { title: string; description?: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  return <DialogPrimitive.Root open onOpenChange={open => { if (!open) onClose() }}><DialogPrimitive.Portal><DialogPrimitive.Overlay className="dialog-shade" /><DialogPrimitive.Content className={wide ? 'dialog dialog-wide' : 'dialog'} {...(description ? {} : { 'aria-describedby': undefined })}><header className="dialog-header"><div><DialogPrimitive.Title>{title}</DialogPrimitive.Title>{description && <DialogPrimitive.Description>{description}</DialogPrimitive.Description>}</div><DialogPrimitive.Close className="icon-button" aria-label="Close"><X size={19} /></DialogPrimitive.Close></header>{children}</DialogPrimitive.Content></DialogPrimitive.Portal></DialogPrimitive.Root>
}
export function Empty({ title, description, icon, action }: { title: string; description?: string; icon?: ReactNode; action?: ReactNode }) { return <div className="empty"><span className="empty-icon">{icon || <Box size={23} />}</span><h3>{title}</h3>{description && <p>{description}</p>}{action}</div> }
export function Tabs({ items, selected, onChange, label = 'Views' }: { items: string[]; selected: string; onChange: (value: string) => void; label?: string }) { return <div className="tabs" role="group" aria-label={label}>{items.map(item => <button type="button" key={item} aria-pressed={item === selected} className={item === selected ? 'selected' : ''} onClick={() => onChange(item)}>{item}</button>)}</div> }
export function Pagination({ page, pages, onChange }: { page: number; pages: number; onChange: (page: number) => void }) { return <div className="pagination"><button className="icon-button" disabled={page <= 0} onClick={() => onChange(page - 1)} aria-label="Previous page"><ChevronLeft size={16} /></button><span>{page + 1} / {Math.max(pages, 1)}</span><button className="icon-button" disabled={page + 1 >= pages} onClick={() => onChange(page + 1)} aria-label="Next page"><ChevronRight size={16} /></button></div> }
export function SearchField({ value, onChange, placeholder = 'Search records', id }: { value: string; onChange: (value: string) => void; placeholder?: string; id?: string }) { return <label className="search-field"><Search size={17} /><input id={id} aria-label={placeholder} placeholder={placeholder} value={value} onChange={event => onChange(event.target.value)} /></label> }
export function Trend({ value }: { value: number }) { return <span className={`trend ${value < 0 ? 'down' : ''}`}>{value < 0 ? <ArrowDownRight size={13} /> : <ArrowUpRight size={13} />}{Math.abs(value)}%</span> }
