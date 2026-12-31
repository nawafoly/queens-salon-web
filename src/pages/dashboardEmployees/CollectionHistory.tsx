import { useEffect, useState } from "react";
import { CoreHrService, type PayrollCollection } from "../../services/CoreHrService";
import { WorkspaceCardV2, WorkspaceTableV2 } from "../../components/dashboard-v2/employee-workspace/EmployeeWorkspacePrimitivesV2";

type Props = {
  employeeId: string;
  month: string;
  readOnly: boolean;
  revision: unknown;
  formatMoney: (value: number) => string;
};

export default function CollectionHistory({employeeId, month, readOnly, revision, formatMoney}: Props) {
  const [plans, setPlans] = useState<PayrollCollection[]>([]);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    setLoading(true);
    setFailed(false);
    CoreHrService.listCollections(employeeId)
      .then(rows => { if (current) setPlans(rows); })
      .catch(() => { if (current) setFailed(true); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [employeeId, revision, reload]);

  return <WorkspaceCardV2 title="خطط التحصيل والتحويلات البنكية"
    description="الرصيد يشمل الأشهر القادمة. تُحسب حصة الراتب عند الصرف، ويظهر القسط المؤجل في شهر أصل الالتزام.">
    <button type="button" className="dsv2-btn dsv2-btn--secondary" disabled={loading}
      onClick={() => setReload(n => n+1)}>تحديث الرصيد</button>
    {loading && <p role="status">جارٍ تحديث الأرصدة…</p>}
    {failed && <p role="alert">تعذّر تحميل الخطط. تحقق من الاتصال وتحديث الخادم.</p>}
    {!failed && !loading && !plans.length && <p>لا توجد خطط تحصيل مشتركة.</p>}
    {!failed && plans.map(plan => <Plan key={plan.id} plan={plan} month={month}
      employeeId={employeeId} disabled={loading || readOnly} money={formatMoney}
      refresh={() => setReload(n => n+1)} />)}
  </WorkspaceCardV2>;
}

function Plan({plan, month, employeeId, disabled, money, refresh}: {
  plan: PayrollCollection; month: string; employeeId: string; disabled: boolean;
  money: Props["formatMoney"]; refresh: () => void;
}) {
  const [target, setTarget] = useState(plan.months.find(m => m.month === month)?.month || plan.months[0]?.month || "");
  const [amount, setAmount] = useState("");
  const [received, setReceived] = useState("");
  const [ref, setRef] = useState("");
  const [reason, setReason] = useState("");
  const [voidId, setVoidId] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const row = plan.months.find(m => m.month === target);
  const due = row ? plan.external - row.bank : 0;
  const halalas = /^\d+(\.\d{1,2})?$/.test(amount) ? Math.round(Number(amount)*100) : 0;
  async function submit() {
    if (busy || disabled) return;
    setBusy(true);
    setNotice("");
    try {
      await CoreHrService.postCollection({
        employeeId, ruleId: plan.id,
        ...(voidId ? {action:"void", id:voidId, reason} :
          {action:"receive", month:target, amount:halalas, received, ref}),
      });
      setNotice(voidId ? "تم عكس التحويل." : "تم تسجيل التحويل.");
      setAmount(""); setReceived(""); setRef(""); setReason(""); setVoidId("");
    } catch {
      setNotice("تعذر تأكيد العملية. راجع السجل والمرجع والرصيد قبل إعادة المحاولة.");
    } finally {
      setBusy(false);
      refresh();
    }
  }
  return <section dir="rtl">
    <h4>{plan.title} · {plan.agreement} · {plan.status === "active" ? "نشط" : "متوقف"}</h4>
    <p>الأصل {money(plan.principal)} · المحصل {money(plan.principal-plan.remaining)} · المتبقي <strong>{money(plan.remaining)}</strong></p>
    <p>شهريًا من المسير {money(plan.payroll)} ومن البنك {money(plan.external)}</p>
    <WorkspaceTableV2 headers={["شهر الأصل","المخصوم من المسير","التحويل المؤكد","المتبقي","السجل"]}
      rows={plan.months.map(m => [m.month,money(m.salary),money(m.bank),money(m.remaining),
        <div key={m.month}>{m.history.map(h => <div key={h.id}>
          {h.received} · {h.ref} · {money(h.amount)} {h.reason ? "معكوس — "+h.reason :
            <button type="button" className="dsv2-btn dsv2-btn--secondary" disabled={disabled || busy}
              onClick={() => {setVoidId(h.id); setReason(""); setNotice("");}}>عكس</button>}
        </div>)}</div>])} emptyText="لا توجد أقساط" />
    <fieldset disabled={busy || disabled} className="dsv2-ew-form-grid dsv2-ew-form-grid--3">
      {voidId ? <>
        <label>سبب عكس التحويل {plan.months.flatMap(m=>m.history).find(h=>h.id===voidId)?.ref}
          <input className="dsv2-input" value={reason} maxLength={120} onChange={e=>setReason(e.target.value)} /></label>
        <button className="dsv2-btn dsv2-btn--secondary" type="button" onClick={()=>setVoidId("")}>رجوع</button>
        <button className="dsv2-btn dsv2-btn--primary" type="button" disabled={reason.trim().length<3}
          onClick={()=>void submit()}>تأكيد العكس</button>
      </> : plan.status === "active" && <>
        <label>شهر القسط<select className="dsv2-input" value={target} onChange={e=>{setTarget(e.target.value);setAmount("");}}>
          {plan.months.map(m=><option key={m.month} value={m.month}>{m.month}</option>)}</select></label>
        <label>المبلغ المستلم بالريال · المتاح {money(due)}
          <input className="dsv2-input" type="number" min="0.01" step="0.01" max={due/100} value={amount} onChange={e=>setAmount(e.target.value)} /></label>
        <label>تاريخ الاستلام<input className="dsv2-input" type="date" value={received} onChange={e=>setReceived(e.target.value)} /></label>
        <label>مرجع الإيصال البنكي<input className="dsv2-input" value={ref} maxLength={120} onChange={e=>setRef(e.target.value)} /></label>
        <button type="button" className="dsv2-btn dsv2-btn--primary" disabled={!received || ref.trim().length<3 || halalas<=0 || halalas>due}
          onClick={()=>void submit()}>تأكيد استلام التحويل</button>
      </>}
    </fieldset>
    <p role="status">{notice}</p>
  </section>;
}
