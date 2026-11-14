import { useEffect, useState } from 'react';
import { FilePlus, Loader2, Receipt } from 'lucide-react';
import Modal from '../Modal';
import {
  CampoFecha,
  ClientPreview,
  emitirPdf,
  errorDeFecha,
  InvoiceIssuedView,
  IssuerMissing,
  memberParty,
  type EmisionPdf,
} from './InvoiceShared';
import {
  fetchBillingSettings,
  fetchMembersBilling,
  issueInvoiceFromPayments,
  paymentsForInvoiceDate,
} from '../../lib/api';
import { invoiceTotals, lineAmounts, VAT_RATE } from '../../lib/invoiceMath';
import { formatDateES, todayISO } from '../../lib/dates';
import {
  memberFullName,
  type Member,
  type MemberBilling,
  type MonthPaymentStatus,
  type PendingPayment,
} from '../../lib/types';

const EUR = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });
const diaMes = (iso: string) => formatDateES(iso).replace(/^[^,]+,\s*/, '');

/** Fecha que se propone: la del último pago pendiente (o hoy si no hay) */
function fechaPropuesta(pending: PendingPayment[]): string {
  return pending.reduce((d, p) => (p.entry_date > d ? p.entry_date : d), '') || todayISO();
}

/**
 * Factura de las cuotas de un socio (desde la lista de socios), con la fecha
 * que se elija: entran las cuotas sin facturar del mes de esa fecha hasta ese
 * día. Antes de emitir se enseña qué entra: una factura emitida no se puede
 * borrar, así que un toque sin querer no debe crearla.
 */
export default function PaymentsInvoiceModal({
  member,
  status,
  onClose,
  onIssued,
}: {
  member: Member | null;
  status: MonthPaymentStatus | null;
  onClose: () => void;
  onIssued: () => void;
}) {
  const [emisorOk, setEmisorOk] = useState<boolean | null>(null);
  const [fiscal, setFiscal] = useState<MemberBilling | null>(null);
  const [fecha, setFecha] = useState(todayISO());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultado, setResultado] = useState<EmisionPdf | null>(null);

  useEffect(() => {
    if (!member) return;
    setSaving(false);
    setError(null);
    setResultado(null);
    setEmisorOk(null);
    setFiscal(null);
    setFecha(fechaPropuesta(status?.pending ?? []));
    let active = true;
    const id = member.id;
    // NIF y dirección del socio, para enseñar lo que saldrá (si falla, sin ellos)
    void fetchMembersBilling()
      .then((all) => active && setFiscal(all[id] ?? null))
      .catch(() => undefined);
    fetchBillingSettings()
      .then((b) => active && setEmisorOk(Boolean(b.issuer_name?.trim() && b.issuer_nif?.trim())))
      .catch(() => active && setEmisorOk(true)); // si no se puede comprobar, lo dirá el servidor
    return () => {
      active = false;
    };
    // Solo al abrir para otro socio: al recargar la lista tras emitir no se
    // debe borrar la pantalla de «factura emitida»
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [member?.id]);

  if (!member) return null;

  const pendientes = status?.pending ?? [];
  const entran = paymentsForInvoiceDate(pendientes, fecha);
  const noEntran = pendientes.filter((p) => !entran.includes(p));
  const totales = invoiceTotals(entran.map((p) => lineAmounts(p.amount, 1)));
  const fechaError = errorDeFecha(fecha);

  async function handleEmitir() {
    if (!member || saving || fechaError || entran.length === 0) return;
    setSaving(true);
    setError(null);
    try {
      const inv = await issueInvoiceFromPayments(member.id, fecha);
      setResultado(await emitirPdf(inv));
      onIssued();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo emitir la factura.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={member !== null}
      onClose={onClose}
      title={resultado ? 'Factura emitida' : `Factura · ${memberFullName(member)}`}
    >
      {resultado ? (
        <InvoiceIssuedView emision={resultado} onClose={onClose} />
      ) : emisorOk === null ? (
        <div className="flex items-center justify-center py-10 text-zinc-400">
          <Loader2 className="h-5 w-5 animate-spin" />
        </div>
      ) : (
        <div className="space-y-4">
          {!emisorOk && <IssuerMissing />}

          <ClientPreview party={memberParty(member, fiscal)} />

          <CampoFecha
            id="pay-inv-date"
            fecha={fecha}
            onFecha={setFecha}
            error={fechaError}
            ayuda="Por defecto, el día del último pago. Entran las cuotas de ese mes hasta esa fecha."
          />

          {/* Cuotas que entran con la fecha elegida */}
          <div>
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-400">
              Cuotas que entran
            </p>
            {pendientes.length === 0 ? (
              <p className="rounded-xl border border-dashed border-white/10 px-3 py-2.5 text-xs text-zinc-500">
                No tiene cuotas pendientes de facturar.
              </p>
            ) : entran.length === 0 ? (
              <p className="rounded-xl border border-dashed border-white/10 px-3 py-2.5 text-xs text-zinc-500">
                Con esta fecha no entra ninguna cuota: elige un día del mes del pago, igual o posterior a él.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {entran.map((p) => (
                  <li
                    key={p.id}
                    className="flex min-w-0 items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2"
                  >
                    <Receipt className="h-4 w-4 shrink-0 text-accent-300" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold text-zinc-100">{p.concept}</p>
                      <p className="text-[11px] text-zinc-500">Pago del {diaMes(p.entry_date)}</p>
                    </div>
                    <p className="shrink-0 text-xs font-semibold tabular-nums text-zinc-100">
                      {EUR.format(p.amount)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
            {/* Pendientes que quedan fuera (de otro mes o posteriores a la fecha) */}
            {noEntran.length > 0 && (
              <p className="mt-2 text-[11px] leading-relaxed text-zinc-500">
                Quedan para otra factura (son de otro mes o posteriores a la fecha):{' '}
                {noEntran.map((p) => `pago del ${diaMes(p.entry_date)} (${EUR.format(p.amount)})`).join(', ')}.
              </p>
            )}
          </div>

          {/* Totales */}
          {entran.length > 0 && (
            <div className="space-y-1 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 text-xs">
              <div className="flex justify-between text-zinc-400">
                <span>Base imponible</span>
                <span className="tabular-nums">{EUR.format(totales.base)}</span>
              </div>
              <div className="flex justify-between text-zinc-400">
                <span>IVA ({VAT_RATE} %)</span>
                <span className="tabular-nums">{EUR.format(totales.vat)}</span>
              </div>
              <div className="flex justify-between border-t border-white/5 pt-1.5 text-sm font-bold text-white">
                <span>Total</span>
                <span className="tabular-nums">{EUR.format(totales.total)}</span>
              </div>
            </div>
          )}

          {error && <p className="text-sm text-brand-300">{error}</p>}

          <div className="flex gap-2 pt-1">
            <button type="button" onClick={onClose} className="btn-ghost flex-1">
              Cancelar
            </button>
            <button
              type="button"
              onClick={() => void handleEmitir()}
              disabled={saving || !emisorOk || entran.length === 0 || Boolean(fechaError)}
              className="btn-primary flex-1 whitespace-nowrap"
            >
              {saving ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" /> Generando…
                </>
              ) : (
                <>
                  <FilePlus className="h-4 w-4 shrink-0" /> Generar factura
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
