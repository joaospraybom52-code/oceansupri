'use client'

import { useMemo, useState, useEffect } from 'react'
import { Wallet, FileText, StickyNote } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import SearchSelect from '@/components/ui/SearchSelect'
import {
    montarLinhasCusto, statusCusto as status,
    type LinhaCusto as Linha, type OrcamentoCusto as Orcamento, type DisplayRow, type TipoLinhaCusto as Tipo,
} from '@/lib/utils/custo'
import MateriaisInsumoPanel, { type MaterialInsumo } from '@/components/obras-eng/MateriaisInsumoPanel'

const ADMIN_EDIT_EMAIL = 'engjoao@constrowins.eng.br'

type Material = MaterialInsumo

const fmt = (v: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v || 0)

const ESTILO: Record<Tipo, React.CSSProperties> = {
    raiz: { background: '#1F4E78', color: '#fff', fontWeight: 700 },
    subtotal: { background: '#9DC3E6', color: '#10243a', fontWeight: 600 },
    servico: { background: '#FFE699', color: '#5a4a00', fontWeight: 600 },
    insumo: { background: 'transparent', color: 'var(--text-secondary)', fontWeight: 400 },
}
const NIVEL: Record<Tipo, number> = { raiz: 0, subtotal: 1, servico: 2, insumo: 3 }

export default function AcompanhamentoCustoClient({ linhas, orcamento, materiais }: { linhas: Linha[]; orcamento: Orcamento[]; materiais: Material[] }) {
    const obras = useMemo(() => {
        const m = new Map<string, string>()
        for (const l of linhas) if (!m.has(l.obra_plt)) m.set(l.obra_plt, l.obra || l.obra_plt)
        return Array.from(m.entries()).map(([codigo, nome]) => ({ codigo, nome }))
    }, [linhas])

    const [obraSel, setObraSel] = useState(obras[0]?.codigo ?? '')
    const [sel, setSel] = useState<{ item: string; descr: string; ins_cins: string } | null>(null)

    // Exportação em PDF de VÁRIAS obras de uma vez
    const [showExport, setShowExport] = useState(false)
    const [exportSel, setExportSel] = useState<string[]>([])
    const abrirExport = () => { setExportSel(obraSel ? [obraSel] : []); setShowExport(true) }
    const toggleExport = (cod: string) =>
        setExportSel(prev => prev.includes(cod) ? prev.filter(c => c !== cod) : [...prev, cod])
    const gerarExport = () => {
        if (exportSel.length === 0) return
        const ordenadas = obras.filter(o => exportSel.includes(o.codigo)).map(o => o.codigo)
        window.open(`/obras-eng/acompanhamento-custo/relatorio?obras=${encodeURIComponent(ordenadas.join(','))}`, '_blank', 'noopener')
        setShowExport(false)
    }

    // Orçamento mutável (PLANEJADO editável só pelo admin nas linhas de insumo).
    const supabase = createClient()
    const [orc, setOrc] = useState<Orcamento[]>(orcamento)
    const [canEdit, setCanEdit] = useState(false)
    const [salvando, setSalvando] = useState<string | null>(null)
    useEffect(() => {
        supabase.auth.getUser().then(({ data }) => {
            setCanEdit((data.user?.email || '').toLowerCase() === ADMIN_EDIT_EMAIL)
        })
    }, [])

    // Grava o PLANEJADO de um insumo. Atualiza a linha existente do orçamento
    // (casando por item + insumo normalizado) ou insere uma nova. As somas das
    // linhas amarelas (serviço) e azuis (raiz/subtotal) recalculam sozinhas.
    async function salvarPlanejado(item: string, insumoNome: string, raw: string, observacao?: string) {
        // Aceita formato pt-BR: "167.392,50" -> 167392.50 (ponto = milhar, vírgula = decimal)
        const valor = parseFloat(String(raw).replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.'))
        if (isNaN(valor) || valor < 0) return
        const insumoUpper = insumoNome.trim().toUpperCase()
        const chave = `${item}|${insumoUpper}`
        const existente = orc.find(o => o.obra_plt === obraSel && (o.item_plt || '') === item && (o.insumo || '').trim().toUpperCase() === insumoUpper)
        const obs = (observacao ?? '').trim() || null
        // Nada mudou (nem valor, nem observação)? não grava.
        if (existente && Number(existente.valor_planejado || 0) === valor && (existente.observacao ?? null) === obs) return
        const quem = (await supabase.auth.getUser()).data.user?.email ?? null
        const agora = new Date().toISOString()
        setSalvando(chave)
        try {
            if (existente) {
                const antes = { valor: existente.valor_planejado, obs: existente.observacao }
                setOrc(prev => prev.map(o => o.id === existente.id ? { ...o, valor_planejado: valor, observacao: obs, alterado_por: quem, alterado_em: agora } : o))
                const { error } = await supabase.from('custo_orcamento')
                    .update({ valor_planejado: valor, observacao: obs, alterado_por: quem, alterado_em: agora, atualizado_em: agora })
                    .eq('id', existente.id)
                if (error) {
                    setOrc(prev => prev.map(o => o.id === existente.id ? { ...o, valor_planejado: antes.valor, observacao: antes.obs } : o))
                    throw error
                }
            } else {
                const { data, error } = await supabase.from('custo_orcamento')
                    .insert({ obra_plt: obraSel, item_plt: item, insumo: insumoNome, valor_planejado: valor, observacao: obs, alterado_por: quem, alterado_em: agora })
                    .select('id').single()
                if (error) throw error
                setOrc(prev => [...prev, { id: (data as any).id, obra_plt: obraSel, item_plt: item, insumo: insumoNome, valor_planejado: valor, observacao: obs, alterado_por: quem, alterado_em: agora }])
            }
        } catch (e) {
            console.error('Erro ao salvar planejado:', e)
            alert('Não foi possível salvar o valor planejado.')
        } finally {
            setSalvando(null)
        }
    }

    // Modal de confirmação de alteração do planejado.
    const [editando, setEditando] = useState<{ item: string; descricao: string; ins_cins: string; atual: number } | null>(null)
    const [novoValor, setNovoValor] = useState('')
    const [novaObs, setNovaObs] = useState('')

    /** Linha do orçamento de um insumo (para ler a observação já salva). */
    const linhaOrc = (item: string, insumoNome: string) =>
        orc.find(o => o.obra_plt === obraSel && (o.item_plt || '') === item
            && (o.insumo || '').trim().toUpperCase() === insumoNome.trim().toUpperCase()) ?? null

    function abrirEdicao(r: DisplayRow) {
        setEditando({ item: r.item, descricao: r.descricao, ins_cins: r.ins_cins, atual: r.planej })
        setNovoValor(r.planej ? r.planej.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '')
        setNovaObs(linhaOrc(r.item, r.descricao)?.observacao ?? '')
    }
    async function confirmarEdicao() {
        if (!editando) return
        await salvarPlanejado(editando.item, editando.descricao, novoValor, novaObs)
        setEditando(null)
    }

    /** dd/mm/aaaa da última alteração, para o rodapé da observação. */
    const quando = (iso?: string | null) => iso ? new Date(iso).toLocaleDateString('pt-BR') : ''

    const materiaisSel = useMemo(() => {
        if (!sel) return []
        return materiais
            .filter(m => m.obra_plt === obraSel && (m.item_plt || '') === sel.item && (m.ins_cins || '') === sel.ins_cins)
            .sort((a, b) => Number(b.valor || 0) - Number(a.valor || 0))
    }, [materiais, obraSel, sel])

    const { rows, atualizado } = useMemo(
        () => montarLinhasCusto(linhas, orc, obraSel),
        [linhas, orc, obraSel],
    )
    const th: React.CSSProperties = { padding: '10px 12px', fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px', color: 'var(--text-muted)', textAlign: 'right', whiteSpace: 'nowrap', position: 'sticky', top: 0, background: 'var(--bg-secondary)' }
    const td: React.CSSProperties = { padding: '8px 12px', fontSize: '13px', textAlign: 'right', whiteSpace: 'nowrap' }

    return (
        <div>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '16px', marginBottom: '20px' }}>
                <div>
                    <h1 style={{ fontSize: '24px', fontWeight: 800, marginBottom: '4px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <Wallet size={22} color="#10b981" /> Acompanhamento de Custo
                    </h1>
                    <p style={{ fontSize: '14px', color: 'var(--text-muted)' }}>Orçado × realizado por item (origem: UAU){atualizado ? ` · atualizado em ${new Date(atualizado).toLocaleString('pt-BR')}` : ''}</p>
                    {canEdit && <p style={{ fontSize: '12px', color: 'var(--accent-green)', marginTop: '2px' }}>✏️ Você pode editar o Planejado das linhas de insumo (sem cor) — os subtotais recalculam automaticamente.</p>}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <SearchSelect
                        options={obras.map(o => ({ value: o.codigo, label: o.nome }))}
                        value={obraSel}
                        onChange={v => { setObraSel(v); setSel(null) }}
                        placeholder="Selecionar obra..."
                        minWidth={300}
                    />
                    {/* Relatório em PDF — só o admin; permite escolher várias obras */}
                    {canEdit && obras.length > 0 && (
                        <button
                            onClick={abrirExport}
                            className="btn-primary"
                            title="Escolher as obras e exportar o relatório em PDF"
                            style={{ display: 'inline-flex', alignItems: 'center', gap: '7px', padding: '10px 16px', fontSize: '13px', whiteSpace: 'nowrap' }}
                        >
                            <FileText size={16} /> Exportar PDF
                        </button>
                    )}
                </div>
            </div>

            {rows.length === 0 ? (
                <div className="glass-card" style={{ padding: '40px', textAlign: 'center', color: 'var(--text-muted)' }}>
                    Nenhum dado de custo para esta obra.
                </div>
            ) : (
                <div style={{ display: 'flex', gap: '16px', alignItems: 'flex-start' }}>
                    {/* Tabela de custo (encolhe quando o painel abre) */}
                    <div className="glass-card" style={{ padding: '0', overflow: 'hidden', flex: sel ? '1 1 60%' : '1 1 100%', minWidth: 0 }}>
                        <div style={{ overflowX: 'auto', maxHeight: '72vh' }}>
                            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                <thead>
                                    <tr>
                                        <th style={{ ...th, textAlign: 'left', width: '90px' }}>Item</th>
                                        <th style={{ ...th, textAlign: 'left' }}>Descrição</th>
                                        <th style={th}>Planejado</th>
                                        <th style={th} title="O que já saiu do caixa (parcela baixada no UAU)">Custo pago</th>
                                        <th style={th} title="Compra/serviço já aprovado, com parcela ainda em aberto">A pagar</th>
                                        <th style={th}>Vinculado</th>
                                        <th style={th}>Saldo</th>
                                        <th style={{ ...th, textAlign: 'center' }}>Status</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {rows.map((r, i) => {
                                        const aPagar = r.aprov - r.pago
                                        const saldo = r.planej - r.aprov - r.vinc
                                        const st = status(r.planej, saldo)
                                        const base = ESTILO[r.tipo]
                                        const clicavel = r.tipo === 'insumo'
                                        const ativo = sel && sel.item === r.item && sel.ins_cins === r.ins_cins
                                        return (
                                            <tr key={i}
                                                onClick={clicavel ? () => setSel(ativo ? null : { item: r.item, descr: r.descricao, ins_cins: r.ins_cins }) : undefined}
                                                style={{ ...base, ...(ativo ? { background: 'rgba(99,102,241,0.22)' } : {}), borderBottom: '1px solid rgba(255,255,255,0.05)', cursor: clicavel ? 'pointer' : 'default' }}>
                                                <td style={{ ...td, textAlign: 'left', fontWeight: r.tipo === 'insumo' ? 400 : 700 }}>{r.item}</td>
                                                <td style={{ ...td, textAlign: 'left', paddingLeft: `${12 + NIVEL[r.tipo] * 16}px`, maxWidth: '360px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                    {clicavel && <span style={{ color: 'var(--accent-blue, #818cf8)', marginRight: '6px' }}>›</span>}{r.descricao}
                                                </td>
                                                <td style={td}>
                                                    {(() => {
                                                        const oc = r.tipo === 'insumo' ? linhaOrc(r.item, r.descricao) : null
                                                        const nota = oc?.observacao?.trim()
                                                        const marca = nota ? (
                                                            // Observação da alteração: ícone com o texto no hover.
                                                            <span
                                                                title={`${nota}${oc?.alterado_por ? `\n— ${oc.alterado_por}${oc.alterado_em ? ' em ' + quando(oc.alterado_em) : ''}` : ''}`}
                                                                style={{ color: '#f59e0b', marginRight: '6px', verticalAlign: 'middle', display: 'inline-flex' }}
                                                            >
                                                                <StickyNote size={13} />
                                                            </span>
                                                        ) : null
                                                        return r.tipo === 'insumo' && canEdit ? (
                                                            <span
                                                                onClick={e => { e.stopPropagation(); abrirEdicao(r) }}
                                                                title="Clique para alterar o planejado (admin)"
                                                                style={{ cursor: 'pointer', borderBottom: '1px dashed rgba(129,140,248,0.7)', paddingBottom: '1px' }}
                                                            >
                                                                {marca}{fmt(r.planej)}
                                                            </span>
                                                        ) : <>{marca}{fmt(r.planej)}</>
                                                    })()}
                                                </td>
                                                <td style={td}>{fmt(r.pago)}</td>
                                                <td style={{ ...td, color: aPagar > 0 ? '#f59e0b' : undefined }}>{fmt(aPagar)}</td>
                                                <td style={td}>{fmt(r.vinc)}</td>
                                                <td style={td}>{fmt(saldo)}</td>
                                                <td style={{ ...td, textAlign: 'center' }}>
                                                    {st.txt && <span style={{ background: st.bg, color: st.fg, padding: '2px 8px', borderRadius: '9999px', fontSize: '11px', fontWeight: 700 }}>{st.txt}</span>}
                                                </td>
                                            </tr>
                                        )
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </div>

                    {/* Painel de materiais do insumo selecionado */}
                    {sel && (
                        <MateriaisInsumoPanel
                            item={sel.item}
                            descricao={sel.descr}
                            materiais={materiaisSel}
                            onClose={() => setSel(null)}
                        />
                    )}
                </div>
            )}

            {/* Modal de confirmação de alteração do planejado */}
            {editando && (
                <div onClick={() => setEditando(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
                    <div onClick={e => e.stopPropagation()} className="glass-card" style={{ padding: '24px', width: '420px', maxWidth: '100%' }}>
                        <h3 style={{ fontSize: '17px', fontWeight: 800, marginBottom: '6px' }}>Alterar valor planejado</h3>
                        <p style={{ fontSize: '13px', color: 'var(--text-muted)', marginBottom: '16px' }}>{editando.item} · {editando.descricao}</p>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '14px' }}>
                            <span style={{ color: 'var(--text-muted)' }}>Valor atual</span>
                            <span style={{ fontWeight: 700 }}>{fmt(editando.atual)}</span>
                        </div>
                        <label style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-secondary)', display: 'block', marginBottom: '6px' }}>Novo valor (R$)</label>
                        <input
                            value={novoValor}
                            autoFocus
                            onChange={e => setNovoValor(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter') confirmarEdicao(); if (e.key === 'Escape') setEditando(null) }}
                            placeholder="0,00"
                            style={{ width: '100%', textAlign: 'right', background: 'rgba(255,255,255,0.06)', border: '1px solid var(--border-glass)', borderRadius: '8px', color: 'var(--text-primary)', padding: '10px 12px', fontSize: '16px', fontWeight: 700, boxSizing: 'border-box' }}
                        />
                        <label style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-secondary)', display: 'block', margin: '14px 0 6px' }}>
                            Observação <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>(por que mudou — fica salvo)</span>
                        </label>
                        <textarea
                            value={novaObs}
                            onChange={e => setNovaObs(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Escape') setEditando(null) }}
                            rows={3}
                            placeholder="Ex.: aditivo aprovado em 20/10, remanejamento de verba da alvenaria..."
                            style={{ width: '100%', background: 'rgba(255,255,255,0.06)', border: '1px solid var(--border-glass)', borderRadius: '8px', color: 'var(--text-primary)', padding: '10px 12px', fontSize: '13px', fontFamily: 'inherit', lineHeight: 1.45, resize: 'vertical', boxSizing: 'border-box' }}
                        />
                        {editando && linhaOrc(editando.item, editando.descricao)?.alterado_em && (
                            <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px' }}>
                                Última alteração por {linhaOrc(editando.item, editando.descricao)?.alterado_por ?? '—'} em {quando(linhaOrc(editando.item, editando.descricao)?.alterado_em)}.
                            </p>
                        )}
                        <p style={{ fontSize: '14px', fontWeight: 700, color: '#f59e0b', margin: '18px 0 16px' }}>⚠️ Tem certeza da alteração?</p>
                        <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                            <button onClick={() => setEditando(null)} className="btn-secondary" style={{ padding: '8px 16px', fontSize: '13px' }}>Cancelar</button>
                            <button onClick={confirmarEdicao} disabled={!!salvando} className="btn-primary" style={{ padding: '8px 16px', fontSize: '13px', opacity: salvando ? 0.6 : 1 }}>
                                {salvando ? 'Salvando…' : 'Confirmar alteração'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Modal: escolher as obras do relatório */}
            {showExport && (
                <div onClick={() => setShowExport(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
                    <div onClick={e => e.stopPropagation()} className="glass-card" style={{ padding: '24px', width: '460px', maxWidth: '100%', display: 'flex', flexDirection: 'column', maxHeight: '80vh' }}>
                        <h3 style={{ fontSize: '17px', fontWeight: 800, marginBottom: '4px' }}>Exportar relatório de custo</h3>
                        <p style={{ fontSize: '13px', color: 'var(--text-muted)', marginBottom: '14px' }}>
                            Marque as obras que quer no PDF — cada uma sai numa página.
                        </p>

                        <div style={{ display: 'flex', gap: '10px', marginBottom: '10px' }}>
                            <button onClick={() => setExportSel(obras.map(o => o.codigo))} className="btn-secondary" style={{ padding: '6px 12px', fontSize: '12px' }}>Selecionar todas</button>
                            <button onClick={() => setExportSel([])} className="btn-secondary" style={{ padding: '6px 12px', fontSize: '12px' }}>Limpar</button>
                            <div style={{ flex: 1 }} />
                            <span style={{ fontSize: '12px', color: 'var(--text-muted)', alignSelf: 'center' }}>{exportSel.length} de {obras.length}</span>
                        </div>

                        <div style={{ overflowY: 'auto', border: '1px solid var(--border-glass)', borderRadius: '8px', padding: '6px' }}>
                            {obras.map(o => {
                                const marcada = exportSel.includes(o.codigo)
                                return (
                                    <label key={o.codigo} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '8px 10px', borderRadius: '6px', cursor: 'pointer', background: marcada ? 'rgba(16,185,129,0.1)' : 'transparent' }}>
                                        <input type="checkbox" checked={marcada} onChange={() => toggleExport(o.codigo)} style={{ width: 15, height: 15, cursor: 'pointer', accentColor: '#10b981' }} />
                                        <span style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
                                            <strong style={{ color: 'var(--text-primary)' }}>{o.codigo}</strong> — {o.nome}
                                        </span>
                                    </label>
                                )
                            })}
                        </div>

                        <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', marginTop: '16px' }}>
                            <button onClick={() => setShowExport(false)} className="btn-secondary" style={{ padding: '8px 16px', fontSize: '13px' }}>Cancelar</button>
                            <button onClick={gerarExport} disabled={exportSel.length === 0} className="btn-primary" style={{ padding: '8px 16px', fontSize: '13px', display: 'inline-flex', alignItems: 'center', gap: '7px', opacity: exportSel.length === 0 ? 0.5 : 1 }}>
                                <FileText size={15} /> Gerar {exportSel.length > 1 ? `(${exportSel.length} obras)` : 'relatório'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}
