import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { motion } from 'framer-motion';
import {
  AlertTriangle,
  BadgeCheck,
  Clock3,
  Euro,
  FilePlus,
  Gift,
  Loader2,
  Mail,
  Power,
  ShieldCheck,
  SlidersHorizontal,
  Ticket,
  Trash2,
  UserPen,
  UserPlus,
} from 'lucide-react';
import Modal from '../Modal';
import AdaptiveActions, { type ActionItem } from '../AdaptiveActions';
import ClassUsageModal from './ClassUsageModal';
import EditMemberModal from './EditMemberModal';
import MemberSheet from './MemberSheet';
import PaymentsInvoiceModal from './PaymentsInvoiceModal';
import MemberFilters, {
  matchesEstado,
  matchesQuery,
  memberFlags,
  ordenar,
  type EstadoKey,
  type OrdenKey,
} from './MemberFilters';
import {
  deleteMember,
  fetchAppSettings,
  fetchMembers,
  fetchMonthPaymentsStatus,
  fetchPlans,
  inviteMember,
  registerPayment,
  resendInvite,
  updateMemberMembership,
  updateMemberProfile,
} from '../../lib/api';
import { addMonthISO, daysFromTodayISO, formatDateES, todayISO } from '../../lib/dates';
import {
  memberFullName,
  type Member,
  type MemberInput,
  type MonthPaymentStatus,
  type Plan,
} from '../../lib/types';

/** Estado de vencimiento de la mensualidad a partir de paid_until */
function dueInfo(paidUntil: string | null) {
  if (!paidUntil) return null;
  const days = daysFromTodayISO(paidUntil);
  if (days < 0) return { kind: 'expired' as const, days };
  if (days <= 1) return { kind: 'soon' as const, days };
  return { kind: 'ok' as const, days };
}

const EMPTY: MemberInput = { first_name: '', last_name: '', phone: '', email: '' };

export default function MembersManager() {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [defaultFee, setDefaultFee] = useState(60);
  const [courtesyClasses, setCourtesyClasses] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [managing, setManaging] = useState<Member | null>(null);
  const [paying, setPaying] = useState<Member | null>(null);
  const [usageFor, setUsageFor] = useState<Member | null>(null);
  const [editing, setEditing] = useState<Member | null>(null);
  const [sheetFor, setSheetFor] = useState<Member | null>(null);
  const [invoicing, setInvoicing] = useState<Member | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  // Cuotas del mes de cada socio (para el botón «Generar factura»)
  const [pagosMes, setPagosMes] = useState<Record<string, MonthPaymentStatus>>({});

  // Filtros de la lista
  const [query, setQuery] = useState('');
  const [estado, setEstado] = useState<EstadoKey>('todos');
  const [orden, setOrden] = useState<OrdenKey>('numero');

  const load = useCallback(async () => {
    try {
      setError(null);
      const [m, p, s, pagos] = await Promise.all([
        fetchMembers(),
        fetchPlans(),
        fetchAppSettings(),
        // Si esto falla, la lista sale igual (solo sin poder facturar)
        fetchMonthPaymentsStatus().catch((e) => {
          console.error(e);
          return {} as Record<string, MonthPaymentStatus>;
        }),
      ]);
      setMembers(m);
      setPlans(p);
      setDefaultFee(s.default_monthly_fee);
      setCourtesyClasses(s.courtesy_classes);
      setPagosMes(pagos);
    } catch (e) {
      console.error(e);
      setError('No se pudieron cargar los socios.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Cuántos socios hay en cada estado (para los contadores de los chips)
  const counts = useMemo(() => {
    const base: Record<EstadoKey, number> = {
      todos: members?.length ?? 0,
      al_dia: 0,
      vence_pronto: 0,
      vencidos: 0,
      sin_activar: 0,
      inactivos: 0,
    };
    for (const m of members ?? []) {
      const f = memberFlags(m, courtesyClasses);
      for (const k of ['al_dia', 'vence_pronto', 'vencidos', 'sin_activar', 'inactivos'] as const) {
        if (matchesEstado(m, k, f)) base[k] += 1;
      }
    }
    return base;
  }, [members, courtesyClasses]);

  // Lista ya buscada, filtrada y ordenada
  const visibles = useMemo(() => {
    const list = (members ?? []).filter(
      (m) => matchesQuery(m, query) && matchesEstado(m, estado, memberFlags(m, courtesyClasses)),
    );
    return ordenar(list, orden);
  }, [members, query, estado, orden, courtesyClasses]);

  const resetFiltros = () => {
    setQuery('');
    setEstado('todos');
  };

  /** Abre una gestión desde la ficha, cerrando antes la ficha */
  const desdeFicha = (accion: (m: Member) => void) => (m: Member) => {
    setSheetFor(null);
    accion(m);
  };

  async function handleResend(m: Member) {
    if (!m.email) return;
    setBusyId(m.id);
    try {
      await resendInvite(m.email);
      window.alert(`Invitación reenviada a ${m.email}.`);
    } catch (e) {
      window.alert(e instanceof Error ? e.message : 'No se pudo reenviar.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(m: Member) {
    if (!window.confirm(`¿Eliminar a ${memberFullName(m)}? Perderá el acceso a la web.`)) return;
    setBusyId(m.id);
    try {
      await deleteMember(m.id);
      await load();
    } catch (e) {
      window.alert(e instanceof Error ? e.message : 'No se pudo eliminar.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="font-display text-lg font-bold text-white">Socios</h2>
        <button onClick={() => setOpen(true)} className="btn-primary !px-3.5 !py-2 text-xs">
          <UserPlus className="h-4 w-4" /> Dar de alta
        </button>
      </div>

      {error && <p className="mb-3 text-sm text-brand-300">{error}</p>}

      {members === null ? (
        <div className="flex items-center justify-center py-12 text-zinc-400">
          <Loader2 className="h-5 w-5 animate-spin" />
        </div>
      ) : members.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-white/10 px-4 py-10 text-center text-sm text-zinc-500">
          Aún no hay socios. Pulsa «Dar de alta» para invitar al primero.
        </p>
      ) : (
        <>
          <MemberFilters
            query={query}
            onQuery={setQuery}
            estado={estado}
            onEstado={setEstado}
            orden={orden}
            onOrden={setOrden}
            counts={counts}
            visibles={visibles.length}
            total={members.length}
            onReset={resetFiltros}
          />

          {visibles.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-white/10 px-4 py-10 text-center text-sm text-zinc-500">
              Ningún socio coincide con la búsqueda.{' '}
              <button
                type="button"
                onClick={resetFiltros}
                className="font-semibold text-brand-300 transition hover:text-brand-200"
              >
                Quitar filtros
              </button>
            </p>
          ) : (
            <div className="space-y-2">
              {visibles.map((m) => {
            // Factura de sus cuotas (este mes o el anterior): solo si tiene alguna sin facturar
            const pagos = pagosMes[m.id];
            const pendientes = pagos?.pending.length ?? 0;
            const facturaItem: ActionItem = {
              key: 'invoice',
              label: 'Generar factura',
              icon: FilePlus,
              onClick: () => setInvoicing(m),
              disabled: pendientes === 0,
              hint:
                pendientes > 0
                  ? undefined
                  : pagos?.invoiced.length
                    ? `Ya facturada: ${pagos.invoiced.join(', ')}`
                    : 'Sin cuotas pendientes',
            };
            const actionItems: ActionItem[] =
              m.role === 'admin'
                ? []
                : [
                    {
                      key: 'edit',
                      label: 'Editar datos',
                      icon: UserPen,
                      onClick: () => setEditing(m),
                    },
                    {
                      key: 'pay',
                      label: 'Registrar pago',
                      icon: Euro,
                      onClick: () => setPaying(m),
                      iconClassName: '!text-accent-300 hover:!text-accent-200',
                    },
                    facturaItem,
                    {
                      key: 'usage',
                      label: 'Clases y créditos',
                      icon: Ticket,
                      onClick: () => setUsageFor(m),
                    },
                    {
                      key: 'manage',
                      label: 'Gestionar membresía',
                      icon: SlidersHorizontal,
                      onClick: () => setManaging(m),
                    },
                    ...(!m.activated && m.email
                      ? [
                          {
                            key: 'resend',
                            label: 'Reenviar invitación',
                            icon: Mail,
                            onClick: () => void handleResend(m),
                            disabled: busyId === m.id,
                            loading: busyId === m.id,
                          } as ActionItem,
                        ]
                      : []),
                    {
                      key: 'delete',
                      label: 'Eliminar socio',
                      icon: Trash2,
                      onClick: () => void handleDelete(m),
                      danger: true,
                      disabled: busyId === m.id,
                    },
                  ];
            return (
              <motion.div
                key={m.id}
                layout
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                className="card min-w-0 p-2.5"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  {/* Toda la zona de datos abre la ficha, donde está el detalle */}
                  <button
                    type="button"
                    onClick={() => setSheetFor(m)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                    aria-label={`Ver ficha de ${memberFullName(m)}`}
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-600/15 font-display text-[11px] font-bold text-brand-300 ring-1 ring-brand-500/20">
                      #{m.member_no}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-sm font-semibold text-white">
                          {memberFullName(m)}
                        </span>
                        {m.role === 'admin' && (
                          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-brand-300" />
                        )}
                        {!m.activated && (
                          <Clock3 className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                        )}
                      </span>
                      {m.role !== 'admin' && (
                        <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                          {/* Estado */}
                          {(() => {
                            const f = memberFlags(m, courtesyClasses);
                            if (!m.activated)
                              return <span className="text-zinc-500">Sin activar</span>;
                            if (!f.effectiveActive)
                              return <span className="font-semibold text-brand-300">Inactivo</span>;
                            if (f.inCourtesy)
                              return (
                                <span className="inline-flex items-center gap-1 font-semibold text-amber-300">
                                  <Gift className="h-3 w-3" /> Cortesía {m.courtesy_used ?? 0}/
                                  {courtesyClasses}
                                </span>
                              );
                            return <span className="font-semibold text-accent-300">Activo</span>;
                          })()}
                          {/* Plan, solo si no es la cuota estándar */}
                          {m.plan_name && <span className="text-zinc-500">{m.plan_name}</span>}
                          {/* Vencimiento */}
                          {(() => {
                            const due = dueInfo(m.paid_until);
                            if (!due) return null;
                            if (due.kind === 'expired')
                              return <span className="text-brand-300">Vencido</span>;
                            if (due.kind === 'soon')
                              return (
                                <span className="text-amber-300">
                                  {due.days === 0 ? 'Vence hoy' : 'Vence mañana'}
                                </span>
                              );
                            return (
                              <span className="text-zinc-500">
                                Vence {formatDateES(m.paid_until!).replace(/^[^,]+,\s*/, '')}
                              </span>
                            );
                          })()}
                          {/* Consumo de la semana */}
                          {m.week_limit != null && (
                            <span
                              className={`inline-flex items-center gap-1 tabular-nums ${
                                (m.week_used ?? 0) >= m.week_limit
                                  ? 'font-semibold text-brand-300'
                                  : 'text-zinc-500'
                              }`}
                            >
                              <Ticket className="h-3 w-3" />
                              {m.week_used ?? 0}/{m.week_limit}
                            </span>
                          )}
                        </span>
                      )}
                    </span>
                  </button>
                  {actionItems.length > 0 && <AdaptiveActions items={actionItems} reserve={140} />}
                </div>
              </motion.div>
                );
              })}
            </div>
          )}
        </>
      )}

      <NewMemberModal open={open} onClose={() => setOpen(false)} onDone={load} />
      <ClassUsageModal member={usageFor} onClose={() => setUsageFor(null)} onChanged={load} />
      <EditMemberModal member={editing} onClose={() => setEditing(null)} onSaved={load} />
      <MemberSheet
        member={sheetFor}
        courtesyClasses={courtesyClasses}
        onClose={() => setSheetFor(null)}
        onEditar={desdeFicha(setEditing)}
        onPagar={desdeFicha(setPaying)}
        onClases={desdeFicha(setUsageFor)}
        onMembresia={desdeFicha(setManaging)}
      />
      <MembershipModal
        member={managing}
        plans={plans}
        onClose={() => setManaging(null)}
        onSaved={load}
      />
      <PaymentsInvoiceModal
        member={invoicing}
        status={invoicing ? (pagosMes[invoicing.id] ?? null) : null}
        onClose={() => setInvoicing(null)}
        onIssued={() => void load()}
      />
      <PaymentModal
        member={paying}
        plans={plans}
        defaultFee={defaultFee}
        onClose={() => setPaying(null)}
        onSaved={load}
      />
    </section>
  );
}

function PaymentModal({
  member,
  plans,
  defaultFee,
  onClose,
  onSaved,
}: {
  member: Member | null;
  plans: Plan[];
  defaultFee: number;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const memberPlan = member ? plans.find((p) => p.id === member.plan_id) : undefined;
  const suggested = memberPlan ? memberPlan.monthly_price : defaultFee;
  const [amount, setAmount] = useState('');
  const [paidAt, setPaidAt] = useState(todayISO());
  const [createIncome, setCreateIncome] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doneUntil, setDoneUntil] = useState<string | null>(null);
  const [deducted, setDeducted] = useState(0);
  // Pregunta de confirmación cuando el socio aún tiene el pago vigente
  const [confirmando, setConfirmando] = useState(false);

  useEffect(() => {
    if (member) {
      setConfirmando(false);
      const plan = plans.find((p) => p.id === member.plan_id);
      setAmount(String(plan ? plan.monthly_price : defaultFee));
      setPaidAt(todayISO());
      setCreateIncome(true);
      setError(null);
      setDoneUntil(null);
      setDeducted(0);
    }
    // Solo reinicializamos al abrir el modal para OTRO socio. Si dependiéramos
    // también de `plans`/`defaultFee`, al recargarlos tras registrar el pago
    // (onSaved) este efecto borraría `doneUntil` y con él la pantalla de éxito.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [member?.id]);

  if (!member) return null;

  // Mismo cálculo que register_payment: un mes desde el vencimiento actual si
  // aún no ha llegado en la fecha del pago; si no, desde la fecha del pago
  const fechaPago = paidAt || todayISO();
  const baseVencimiento =
    member.paid_until && member.paid_until > fechaPago ? member.paid_until : fechaPago;
  const nuevoVencimiento = addMonthISO(baseVencimiento);
  // Pago vigente: en la fecha del pago todavía no ha llegado su vencimiento.
  // Registrar otro sumaría un mes más, así que antes se pregunta.
  const pagoVigente = Boolean(member.paid_until && member.paid_until > fechaPago);

  const importe = (): number | null | undefined => {
    const value = amount.trim() ? Number(amount.replace(',', '.')) : null;
    return value != null && (!Number.isFinite(value) || value < 0) ? undefined : value;
  };

  // Botón «Registrar pago»: con un pago vigente, primero la confirmación
  function pedirRegistro() {
    setError(null);
    if (importe() === undefined) {
      setError('Importe no válido.');
      return;
    }
    if (pagoVigente) setConfirmando(true);
    else void handlePay();
  }

  async function handlePay() {
    if (!member || saving) return;
    const value = importe();
    if (value === undefined) {
      setError('Importe no válido.');
      setConfirmando(false);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await registerPayment(member.id, createIncome, value, paidAt || null);
      setDoneUntil(res.paid_until);
      setDeducted(res.courtesy_reset);
      await onSaved();
    } catch (err) {
      console.error(err);
      setError('No se pudo registrar el pago. Inténtalo de nuevo.');
      setConfirmando(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={member !== null}
      onClose={onClose}
      title={
        confirmando && !doneUntil ? '¿Registrar otro pago?' : `Registrar pago · ${memberFullName(member)}`
      }
    >
      {doneUntil ? (
        <div className="space-y-4 text-center">
          <motion.div
            initial={{ scale: 0.6, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 260, damping: 18 }}
            className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-accent-500/15 ring-2 ring-accent-500/40"
          >
            <BadgeCheck className="h-7 w-7 text-accent-400" />
          </motion.div>
          <div>
            <p className="font-display text-base font-bold text-white">Pago registrado</p>
            <p className="mt-1 text-sm text-zinc-400">
              Cuenta activa hasta el{' '}
              <span className="font-medium capitalize text-zinc-200">{formatDateES(doneUntil)}</span>.
            </p>
            {deducted > 0 && (
              <p className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-accent-500/10 px-3 py-1.5 text-xs text-accent-200 ring-1 ring-accent-500/25">
                <Gift className="h-3.5 w-3.5" /> Se {deducted === 1 ? 'le ha' : 'le han'} perdonado{' '}
                {deducted} {deducted === 1 ? 'clase' : 'clases'} de cortesía: su contador vuelve a
                cero.
              </p>
            )}
          </div>
          <button onClick={onClose} className="btn-primary w-full">
            Listo
          </button>
        </div>
      ) : confirmando && member.paid_until ? (
        // El socio aún tiene el pago vigente: confirmar antes de sumar otro mes
        <div className="space-y-4" role="alertdialog" aria-labelledby="pay-confirm-text">
          <div className="flex flex-col items-center gap-3 py-1 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30">
              <AlertTriangle className="h-6 w-6" />
            </span>
            <p id="pay-confirm-text" className="text-sm leading-relaxed text-zinc-200">
              El pago de <strong className="text-white">{memberFullName(member)}</strong> está activo
              hasta el{' '}
              <strong className="text-white">{formatDateES(member.paid_until)}</strong>.
              ¿Estás seguro de que quieres registrar otro pago?
            </p>
            <p className="text-xs leading-relaxed text-zinc-500">
              Si lo registras, pasará a vencer el{' '}
              <span className="text-zinc-300">{formatDateES(nuevoVencimiento)}</span>.
            </p>
          </div>
          <div className="flex gap-2 pt-1">
            <button
              type="button"
              onClick={() => setConfirmando(false)}
              disabled={saving}
              className="btn-ghost flex-1"
            >
              No, volver
            </button>
            <button
              type="button"
              onClick={() => void handlePay()}
              disabled={saving}
              className="btn-primary flex-1 whitespace-nowrap"
            >
              {saving ? 'Registrando…' : 'Sí, registrar'}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Antes y después: el pago suma un mes al vencimiento actual (o a la
              fecha del pago si ya estaba vencido), así se ve qué va a quedar */}
          <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-sm text-zinc-300">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-zinc-400">Vence ahora</span>
              <span className="text-right font-medium capitalize text-zinc-100">
                {member.paid_until ? formatDateES(member.paid_until) : 'Sin pago registrado'}
              </span>
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-3 border-t border-white/5 pt-1.5">
              <span className="text-zinc-400">Con este pago</span>
              <span className="text-right font-semibold capitalize text-accent-300">
                {formatDateES(nuevoVencimiento)}
              </span>
            </div>
          </div>

          <div>
            <label htmlFor="pay-date" className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-400">
              Fecha del pago
            </label>
            <input
              id="pay-date"
              type="date"
              className="input"
              value={paidAt}
              onChange={(e) => setPaidAt(e.target.value)}
            />
            {/* Sin límite: puede ser un día pasado (pago registrado con retraso)
                o futuro (p. ej. el día del vencimiento, si paga por adelantado) */}
            <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-600">
              Por defecto hoy. Puedes poner un día anterior o posterior (por ejemplo, el del
              vencimiento): el mes de cuota y el ingreso se cuentan desde esta fecha.
            </p>
          </div>

          <div>
            <label htmlFor="pay-amount" className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-400">
              Importe cobrado (€)
            </label>
            <input
              id="pay-amount"
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0"
              className="input"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
            <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-600">
              Puesto automáticamente: {memberPlan ? `plan «${memberPlan.name}»` : 'cuota estándar'} ·{' '}
              {suggested.toLocaleString('es-ES')} €. Cámbialo solo si cobras otra cantidad.
            </p>
          </div>

          <button
            type="button"
            onClick={() => setCreateIncome((v) => !v)}
            className={`flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left transition ${
              createIncome ? 'border-accent-500/40 bg-accent-500/10' : 'border-white/10 bg-white/[0.03]'
            }`}
          >
            <span className="flex items-center gap-2 text-sm font-medium text-zinc-100">
              <Euro className={`h-4 w-4 ${createIncome ? 'text-accent-400' : 'text-zinc-500'}`} />
              Registrar el ingreso en Economía
            </span>
            <span className={`text-xs ${createIncome ? 'text-accent-300' : 'text-zinc-500'}`}>
              {createIncome ? 'sí' : 'no'}
            </span>
          </button>

          {error && <p className="text-sm text-brand-300">{error}</p>}

          <div className="flex gap-2 pt-1">
            <button type="button" onClick={onClose} className="btn-ghost flex-1">
              Cancelar
            </button>
            <button type="button" onClick={pedirRegistro} disabled={saving} className="btn-primary flex-1">
              <Euro className="h-4 w-4" />
              {saving ? 'Registrando…' : 'Registrar pago'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function NewMemberModal({
  open,
  onClose,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [form, setForm] = useState<MemberInput>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (open) {
      setForm(EMPTY);
      setError(null);
      setDone(false);
    }
  }, [open]);

  const set = <K extends keyof MemberInput>(k: K, v: MemberInput[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await inviteMember(form);
      setDone(true);
      await onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo dar de alta al socio.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Dar de alta un socio">
      {done ? (
        <div className="space-y-4 text-center">
          <motion.div
            initial={{ scale: 0.6, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 260, damping: 18 }}
            className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-accent-500/15 ring-2 ring-accent-500/40"
          >
            <Mail className="h-7 w-7 text-accent-400" />
          </motion.div>
          <div>
            <p className="font-display text-base font-bold text-white">¡Socio dado de alta!</p>
            <p className="mt-1 text-sm text-zinc-400">
              Le hemos enviado un email a <span className="font-medium text-zinc-200">{form.email}</span>{' '}
              para que cree su contraseña.
            </p>
          </div>
          <button onClick={onClose} className="btn-primary w-full">
            Listo
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="m-first" className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-400">
                Nombre
              </label>
              <input
                id="m-first"
                required
                className="input"
                placeholder="Nombre"
                value={form.first_name}
                onChange={(e) => set('first_name', e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="m-last" className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-400">
                Apellidos
              </label>
              <input
                id="m-last"
                required
                className="input"
                placeholder="Apellidos"
                value={form.last_name}
                onChange={(e) => set('last_name', e.target.value)}
              />
            </div>
          </div>
          <div>
            <label htmlFor="m-phone" className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-400">
              Teléfono
            </label>
            <input
              id="m-phone"
              type="tel"
              className="input"
              placeholder="Opcional"
              value={form.phone}
              onChange={(e) => set('phone', e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="m-email" className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-400">
              Email
            </label>
            <input
              id="m-email"
              type="email"
              required
              className="input"
              placeholder="socio@email.com"
              value={form.email}
              onChange={(e) => set('email', e.target.value)}
            />
            <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-600">
              Recibirá un email para crear su contraseña y activar la cuenta.
            </p>
          </div>

          {error && <p className="text-sm text-brand-300">{error}</p>}

          <div className="flex gap-2 pt-1">
            <button type="button" onClick={onClose} className="btn-ghost flex-1">
              Cancelar
            </button>
            <button type="submit" disabled={saving} className="btn-primary flex-1">
              {saving ? 'Enviando…' : 'Dar de alta e invitar'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function MembershipModal({
  member,
  plans,
  onClose,
  onSaved,
}: {
  member: Member | null;
  plans: Plan[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [active, setActive] = useState(false);
  const [planId, setPlanId] = useState<string | null>(null);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (member) {
      setActive(member.membership_active);
      setPlanId(member.plan_id);
      setFirstName(member.first_name ?? '');
      setLastName(member.last_name ?? '');
      setPhone(member.phone ?? '');
      setError(null);
    }
  }, [member]);

  if (!member) return null;

  async function handleSave() {
    if (!member) return;
    setSaving(true);
    setError(null);
    try {
      await updateMemberProfile(member.id, {
        first_name: firstName.trim() || null,
        last_name: lastName.trim() || null,
        phone: phone.trim() || null,
      });
      await updateMemberMembership(member.id, { membership_active: active, plan_id: planId });
      await onSaved();
      onClose();
    } catch (err) {
      console.error(err);
      setError('No se pudo guardar. Inténtalo de nuevo.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={member !== null} onClose={onClose} title={`Membresía · ${memberFullName(member)}`}>
      <div className="space-y-4">
        {/* Activo / inactivo */}
        <button
          type="button"
          onClick={() => setActive((v) => !v)}
          className={`flex w-full items-center justify-between rounded-xl border px-4 py-3 transition ${
            active
              ? 'border-accent-500/40 bg-accent-500/10'
              : 'border-white/10 bg-white/[0.03]'
          }`}
        >
          <span className="flex items-center gap-2 text-sm font-medium text-zinc-100">
            <Power className={`h-4 w-4 ${active ? 'text-accent-400' : 'text-zinc-500'}`} />
            {active ? 'Socio activo' : 'Socio inactivo'}
          </span>
          <span className={`text-xs ${active ? 'text-accent-300' : 'text-zinc-500'}`}>
            {active ? 'puede reservar' : 'no puede reservar'}
          </span>
        </button>

        {/* Datos de contacto (editables) */}
        <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-400">Datos de contacto</p>
          <div className="grid grid-cols-2 gap-2">
            <input
              className="input"
              placeholder="Nombre"
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
            />
            <input
              className="input"
              placeholder="Apellidos"
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
            />
          </div>
          <input
            type="tel"
            className="input mt-2"
            placeholder="Teléfono"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </div>

        {/* Plan de mensualidad */}
        <div>
          <label htmlFor="mm-plan" className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-400">
            Plan de mensualidad
          </label>
          <select
            id="mm-plan"
            className="input"
            value={planId ?? ''}
            onChange={(e) => setPlanId(e.target.value || null)}
          >
            <option value="">— Cuota estándar —</option>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.monthly_price.toLocaleString('es-ES')} €/mes
              </option>
            ))}
          </select>
          <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-600">
            Determina la cuota que aporta este socio a los ingresos mensuales. Sin plan, se aplica
            la cuota estándar de «Configuración».
          </p>
        </div>

        <p className="text-[11px] leading-relaxed text-zinc-500">
          Un socio inactivo no puede reservar clases ni cuenta en los ingresos hasta que lo
          reactives (por ejemplo, tras el pago).
        </p>

        {error && <p className="text-sm text-brand-300">{error}</p>}

        <div className="flex gap-2 pt-1">
          <button type="button" onClick={onClose} className="btn-ghost flex-1">
            Cancelar
          </button>
          <button type="button" onClick={() => void handleSave()} disabled={saving} className="btn-primary flex-1">
            {saving ? 'Guardando…' : 'Guardar'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
