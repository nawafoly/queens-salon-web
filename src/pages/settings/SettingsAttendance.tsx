import ShiftControlSection from "../dashboardEmployees/ShiftControlSection";
import { EmployeeLanguageProvider } from "../dashboardEmployees/employeeLanguage";
import DashboardNumberInputV2 from "../../components/dashboard-v2/DashboardNumberInputV2";
import { useEffect, useRef, useState } from "react";
import ZoneMap from "./zoneMap/ZoneMap";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faFingerprint,
  faLocationDot,
  faPlus,
  faRotateRight,
  faSave,
  faTrash,
} from "@fortawesome/free-solid-svg-icons";

import {
  DashboardEmptyStateV2,
  DashboardErrorStateV2,
  DashboardFieldV2,
  DashboardSkeletonV2,
} from "../../components/dashboard-v2";
import { AppSettingsService, type AppSettings } from "../../services/AppSettingsService";
import {
  buildWorkZoneId,
  listWorkZones,
  type WorkZone,
} from "../../services/attendanceSettingsService";
import {
  deleteWorkZoneFromAttendanceWorker,
  upsertWorkZoneInAttendanceWorker,
} from "../../services/attendanceWorkerService";
import "../../styles/dashboard-v2/dashboard-v2.css";
import { settingsText, type DashboardLanguage } from "../../helpers/dashboardSettingsLanguage";

type Props = {
  hasAdminPower: boolean;
  language?: DashboardLanguage;
};

const emptyZone = {
  id: "",
  name: "",
  lat: 24.48914,
  lng: 39.5897,
  radiusMeters: 100,
  active: true,
};

function matchesZone(a: WorkZone, b: WorkZone) {
  return a.id === b.id && a.name === b.name && a.lat === b.lat && a.lng === b.lng &&
    a.radiusMeters === b.radiusMeters && a.active === b.active;
}

function numberInput(value: number, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function attendanceErrorMessage(error: unknown, fallback: string, language: DashboardLanguage = "ar") {
  const err = (error || {}) as { code?: string; message?: string };
  const code = String(err.code || "").toLowerCase();
  const message = String(err.message || "").trim();

  if (code.includes("permission-denied")) {
    return settingsText(language, "حساب هذه النافذة لا يملك صلاحية قراءة مناطق العمل. سجّل الدخول بحساب Owner / Admin / HR / Reception أو حددي نطاقًا مسموحًا للموظفة.");
  }
  return message || settingsText(language, fallback);
}

export default function SettingsAttendance({ hasAdminPower, language = "ar" }: Props) {
  const t = (text: string) => settingsText(language, text);
  const [settings, setSettings] = useState<AppSettings>(() => AppSettingsService.getCached());
  const [zones, setZones] = useState<WorkZone[]>([]);
  const [zoneDraft, setZoneDraft] = useState(emptyZone);
  const [selection, setSelection] = useState(0);
  const [confirming, setConfirming] = useState<"save" | "delete" | "">("");
  const working = useRef(false);
  const copy = (ar: string, en: string) => language === "en" ? en : ar;
  const [loading, setLoading] = useState(true);
  const [zonesLoading, setZonesLoading] = useState(false);
  const [zonesError, setZonesError] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  const attendance = settings.attendance || AppSettingsService.getDefaults().attendance!;
  const activeZones = zones.filter((zone) => zone.active).length;
  const selected = zones.find(item => item.id === zoneDraft.id);
  const dirty = !matchesZone(zoneDraft, selected || emptyZone);
  const busy = saving || zonesLoading;
  const editable = hasAdminPower && !busy && !zonesError && !selected?.ipRestricted;
  const needsCenter = !selected && zoneDraft.lat === emptyZone.lat && zoneDraft.lng === emptyZone.lng;
  const validDraft = !needsCenter && !!zoneDraft.name.trim() && zoneDraft.name.trim().length <= 160 &&
    Number.isFinite(zoneDraft.lat) && Math.abs(zoneDraft.lat) <= 85 &&
    Number.isFinite(zoneDraft.lng) && Math.abs(zoneDraft.lng) <= 180 &&
    Number.isInteger(zoneDraft.radiusMeters) && zoneDraft.radiusMeters >= 10 && zoneDraft.radiusMeters <= 5000;

  const stats = [
    {
      label: t("حالة النظام"),
      value: attendance.enabled ? t("مفعّل") : t("متوقف"),
      hint: t("زر الحضور في بوابة الموظف"),
      tone: attendance.enabled ? "dsv2-metric-card--success" : "dsv2-metric-card--danger",
    },
    {
      label: t("البصمة"),
      value: attendance.requireBiometric ? t("إلزامية") : t("اختيارية"),
      hint: t("تحقق داخلي مخصص للحضور فقط"),
      tone: "dsv2-metric-card--gold",
    },
    {
      label: t("GPS وRadius"),
      value: attendance.requireWorkZone ? t("إلزامي") : t("غير إلزامي"),
      hint: `${activeZones} ${t("مناطق نشطة")}`,
      tone: "dsv2-metric-card--dark",
    },
    {
      label: t("الدقة المطلوبة"),
      value: `${attendance.maxLocationAccuracyMeters} ${language === "en" ? "m" : "م"}`,
      hint: t("أعلى هامش خطأ مسموح للموقع"),
      tone: "dsv2-metric-card--dark",
    },
  ];

  function selectZone(zone?: WorkZone) {
    setConfirming("");
    setZoneDraft(zone ? {id:zone.id,name:zone.name,lat:zone.lat,lng:zone.lng,
      active:zone.active,radiusMeters:zone.radiusMeters} : emptyZone);
    setSelection(old => old + 1);
  }

  const applyZonesResult = (remoteZones: WorkZone[], id = zoneDraft.id) => {
    setZones(remoteZones);
    setZonesError("");
    selectZone(remoteZones.find(z => z.id === id) ||
      remoteZones.find(z => z.active && z.name === "الفرع الرئيسي") ||
      remoteZones.find(z => z.active) || remoteZones[0]);
  };

  const loadZones = async () => {
    setZonesLoading(true);
    setZonesError("");
    try {
      applyZonesResult(await listWorkZones());
    } catch (error) {
      setZones([]);
      setZonesError(attendanceErrorMessage(error, "تعذر تحميل مناطق العمل.", language));
    } finally {
      setZonesLoading(false);
    }
  };

  const load = async () => {
    setLoading(true);
    setZonesLoading(true);
    setMessage("");
    setZonesError("");

    try {
      const [settingsResult, zonesResult] = await Promise.allSettled([
        AppSettingsService.fetchRemote(),
        listWorkZones(),
      ]);

      if (settingsResult.status === "fulfilled") {
        setSettings(settingsResult.value);
      } else {
        setMessage(attendanceErrorMessage(settingsResult.reason, "تعذر تحميل إعدادات الحضور.", language));
      }

      if (zonesResult.status === "fulfilled") {
        applyZonesResult(zonesResult.value);
      } else {
        setZones([]);
        setZonesError(attendanceErrorMessage(zonesResult.reason, "تعذر تحميل مناطق العمل.", language));
      }
    } finally {
      setZonesLoading(false);
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const patchAttendance = (patch: Partial<typeof attendance>) => {
    if (!hasAdminPower || busy) return;
    setSettings((current) => ({
      ...current,
      attendance: {
        ...(current.attendance || AppSettingsService.getDefaults().attendance!),
        ...patch,
      },
    }));
  };

  // Settings and work zones have separate endpoints. Saving a policy must never
  // rewrite every work zone or commit a map experiment.
  const saveSettings = async () => {
    if (!hasAdminPower || working.current || dirty || busy || confirming) return;
    working.current = true;
    setSaving(true);
    setMessage("");
    try {
      const saved = await AppSettingsService.saveRemote(settings);
      setSettings(saved);
      setMessage(t("تم حفظ إعدادات الحضور والبصمة."));
    } catch (error) {
      setMessage(attendanceErrorMessage(error,"تعذر حفظ الإعدادات.",language));
    } finally {
      setSaving(false);
      working.current = false;
    }
  };

  const submitZone = async () => {
    if (!editable || working.current || !confirming) return;
    const removing = confirming === "delete";
    if (removing ? (!selected || dirty) : (!validDraft || !dirty)) return;
    working.current = true;
    setSaving(true);
    setMessage("");
    setConfirming("");
    const name = zoneDraft.name.trim();
    const id = zoneDraft.id || buildWorkZoneId(name);
    const verify = copy("تعذر تأكيد التغيير. أعد تحميل المناطق قبل المحاولة مجددًا.","Change not confirmed. Reload zones before retrying.");
    try {
      const fresh = (await listWorkZones()).find(item => item.id === id);
      if (zoneDraft.id ? (!selected || !fresh || !matchesZone(fresh,selected) ||
          fresh.updatedAt !== selected.updatedAt || fresh.ipRestricted) : !!fresh) {
        throw new Error(copy("تغيرت المنطقة أو مُعرّفها مستخدم. راجع الاسم أو ألغِ المسودة وحدّث القائمة.",
          "Zone changed or the ID is taken. Check the name or discard your draft and refresh."));
      }
      const intended = {...zoneDraft, id, name};
      if (removing) {
        await deleteWorkZoneFromAttendanceWorker(id);
      } else {
        const result = await upsertWorkZoneInAttendanceWorker(intended);
        if (result.ok !== true || !result.zone) throw new Error(verify);
      }
      const latest = await listWorkZones();
      const found = latest.find(item => item.id === id);
      if (removing ? !!found : (!found || !matchesZone(found,intended))) throw new Error(verify);
      applyZonesResult(latest,removing ? "" : id);
      setMessage(removing ? t("تم حذف منطقة العمل.") : t("تم حفظ منطقة العمل."));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : verify);
    } finally {
      setSaving(false);
      working.current = false;
    }
  };

  if (loading) {
    return (
      <main className="dsv2-page settings-attendance-v2-page" dir={language === "en" ? "ltr" : "rtl"} lang={language}>
        <section className="dsv2-card dsv2-card--padded settings-attendance-v2-state">
          <DashboardSkeletonV2 variant="title" width="36%" />
          <DashboardSkeletonV2 lines={3} width="100%" />
          <DashboardSkeletonV2 variant="block" height={320} />
        </section>
      </main>
    );
  }

  return (
    <main className="dsv2-page settings-attendance-v2-page" dir={language === "en" ? "ltr" : "rtl"} lang={language}>
      <section className="dsv2-card settings-attendance-v2-hero">
        <div className="settings-attendance-v2-hero__content">
          <span className="dsv2-badge dsv2-badge--gold">{t("إعدادات الحضور")}</span>
          <h1 className="dsv2-page-title">{t("الحضور والبصمة")}</h1>
          <p className="dsv2-page-subtitle">
            {t("إدارة التحقق بالبصمة، دقة GPS، ومناطق العمل الجغرافية المتزامنة مع Attendance Worker.")}
          </p>
          <div className="settings-attendance-v2-hero__badges">
            <span className={`dsv2-badge ${attendance.requireBiometric ? "dsv2-badge--success" : ""}`}>
              <FontAwesomeIcon icon={faFingerprint} /> {attendance.requireBiometric ? t("البصمة إلزامية") : t("البصمة اختيارية")}
            </span>
            <span className="dsv2-badge">
              <FontAwesomeIcon icon={faLocationDot} /> {activeZones} {t("مناطق نشطة")}
            </span>
          </div>
        </div>
      </section>

      {hasAdminPower && (
        <EmployeeLanguageProvider language={language}>
          <ShiftControlSection isVisible templatesOnly employeeId="" canManage={hasAdminPower} />
        </EmployeeLanguageProvider>
      )}

      <section className="settings-attendance-v2-metrics" aria-label={t("ملخص إعدادات الحضور")}>
        {stats.map((item) => (
          <article key={item.label} className={`dsv2-metric-card ${item.tone}`}>
            <p className="dsv2-metric-card__label">{item.label}</p>
            <p className="dsv2-metric-card__value">{item.value}</p>
            <p className="dsv2-metric-card__meta">{item.hint}</p>
          </article>
        ))}
      </section>

      {message ? (
        <section className="dsv2-card dsv2-card--padded settings-attendance-v2-message" role="status">
          <span className="dsv2-badge dsv2-badge--gold">{t("حالة العملية")}</span>
          <p>{message}</p>
        </section>
      ) : null}

      <section className="dsv2-card dsv2-card--padded settings-attendance-v2-panel">
        <header className="settings-attendance-v2-panel__head">
          <div>
            <span className="settings-attendance-v2-panel__eyebrow">01</span>
            <h2>{t("سياسة تسجيل الحضور")}</h2>
            <p>{t("هذه الإعدادات تتحكم مباشرة بزر تسجيل الحضور داخل بوابة الموظف.")}</p>
          </div>
          <span className={`dsv2-badge ${hasAdminPower ? "dsv2-badge--success" : ""}`}>
            {hasAdminPower ? t("قابل للتعديل") : t("عرض فقط")}
          </span>
        </header>

        <div className="settings-attendance-v2-toggle-grid">
          {[
            {
              key: "enabled",
              enabled: attendance.enabled,
              title: "تفعيل تسجيل الحضور",
              hint: "عند الإيقاف لا يستطيع الموظف تسجيل حضور أو انصراف.",
              status: attendance.enabled ? "مفعل" : "متوقف",
              patch: { enabled: !attendance.enabled },
            },
            {
              key: "biometric",
              enabled: attendance.requireBiometric,
              title: "إلزام البصمة",
              hint: "يطلب الجهاز تحقق آمن قبل حفظ السجل.",
              status: attendance.requireBiometric ? "إلزامي" : "اختياري",
              patch: { requireBiometric: !attendance.requireBiometric },
            },
            {
              key: "zone",
              enabled: attendance.requireWorkZone,
              title: "إلزام منطقة العمل",
              hint: "يتحقق من GPS وRadius قبل البصمة والحفظ.",
              status: attendance.requireWorkZone ? "إلزامي" : "اختياري",
              patch: { requireWorkZone: !attendance.requireWorkZone },
            },
          ].map((item) => (
            <button
              key={item.key}
              type="button"
              className={`settings-attendance-v2-toggle ${item.enabled ? "is-on" : ""}`}
              disabled={!hasAdminPower || busy}
              aria-pressed={item.enabled}
              onClick={() => patchAttendance(item.patch)}
            >
              <span className="settings-attendance-v2-toggle__mark" aria-hidden="true">
                {item.enabled ? "✓" : ""}
              </span>
              <span className="settings-attendance-v2-toggle__copy">
                <strong>{t(item.title)}</strong>
                <small>{t(item.hint)}</small>
              </span>
              <span className="settings-attendance-v2-toggle__status">{t(item.status)}</span>
            </button>
          ))}
        </div>

        <div className="settings-attendance-v2-accuracy">
          <DashboardFieldV2 id="attendance-max-accuracy" label={t("أقصى دقة مسموحة للموقع بالمتر")}>
            <DashboardNumberInputV2
              id="attendance-max-accuracy"
              className="dsv2-input"
              min={10}
              step={5}
              value={attendance.maxLocationAccuracyMeters}
              disabled={!hasAdminPower || busy}
              onChange={(event) =>
                patchAttendance({
                  maxLocationAccuracyMeters: Math.max(
                    10,
                    numberInput(Number(event.target.value), 120),
                  ),
                })
              }
            />
          </DashboardFieldV2>
        </div>
      </section>

      <section className="dsv2-card dsv2-card--padded settings-attendance-v2-panel">
        <header className="settings-attendance-v2-panel__head">
          <div>
            <span className="settings-attendance-v2-panel__eyebrow">02</span>
            <h2>{copy("حدود مناطق العمل","Work zone boundaries")}</h2>
            <p>{copy("اختر الفرع ثم اختبر المدخل. تخضع البصمة أيضًا لتخصيص الفرع وشروط الحضور.","Select a branch and test its entrance. Assignment and other rules still apply.")}</p>
          </div>
          <span className="dsv2-badge">{zones.length} {t("مناطق محفوظة")}</span>
        </header>

        <div className="settings-attendance-v2-zones-layout">
          <div className="settings-attendance-v2-zone-editor">
            <div className="settings-attendance-v2-map-card">
              {zonesError ? (
                <DashboardErrorStateV2 title={t("تعذر قراءة مناطق العمل")} description={zonesError} compact />
              ) : (
                <>
                  <header className="settings-attendance-v2-zones-list__head">
                    <strong>{selected?.name || copy("نطاق جديد • موقع مبدئي","New zone • initial location")}</strong>
                    <span className="dsv2-badge">{dirty ? copy("تغييرات غير محفوظة","Unsaved changes") :
                      selected ? (selected.active ? t("مفعلة") : t("متوقفة")) : copy("مسودة","Draft")}</span>
                  </header>
                  <ZoneMap key={selection} initial={zoneDraft} saved={selected}
                    language={language} canEdit={hasAdminPower && !selected?.ipRestricted}
                    busy={busy || !!confirming}
                    onChange={geometry => setZoneDraft(old => ({...old,...geometry}))} />
                  {selected?.ipRestricted && <p role="status">{copy(
                    "عرض فقط لحماية شرط شبكة المكتب المرتبط بهذه المنطقة.",
                    "Read only to protect the office network restriction on this zone.")}</p>}
                </>
              )}
            </div>

            {needsCenter && !zonesError && hasAdminPower && <small>{copy(
              "لتفادي حفظ الموقع المبدئي، اختر مركزًا جديدًا من وضع تعديل الحدود.",
              "Choose a new center in Edit boundary before saving a new zone.")}</small>}
            <DashboardFieldV2 id="attendance-zone-name" label={t("اسم المنطقة")}>
              <input
                id="attendance-zone-name"
                className="dsv2-input"
                value={zoneDraft.name}
                disabled={!editable || !!confirming}
                maxLength={160}
                onChange={(event) => setZoneDraft((current) => ({ ...current, name: event.target.value }))}
                placeholder={t("مثال: الفرع الرئيسي")}
              />
            </DashboardFieldV2>

            <button
              type="button"
              className={`settings-attendance-v2-toggle settings-attendance-v2-active-toggle ${zoneDraft.active ? "is-on" : ""}`}
              disabled={!editable || !!confirming}
              aria-pressed={zoneDraft.active}
              onClick={() => setZoneDraft((current) => ({ ...current, active: !current.active }))}
            >
              <span className="settings-attendance-v2-toggle__mark">{zoneDraft.active ? "✓" : ""}</span>
              <span className="settings-attendance-v2-toggle__copy">
                <strong>{zoneDraft.active ? t("منطقة مفعلة") : t("منطقة متوقفة")}</strong>
                <small>{t("المناطق المتوقفة لا تستخدم في تحقق الموظفات.")}</small>
              </span>
              <span className="settings-attendance-v2-toggle__status">{zoneDraft.active ? t("نشطة") : t("متوقفة")}</span>
            </button>

            {confirming ? (
              <section className="dsv2-card dsv2-card--padded" role="group">
                <strong>{confirming === "delete" ? copy("تأكيد حذف المنطقة","Confirm deletion") :
                  copy("مراجعة التعديل قبل الحفظ","Review before saving")}</strong>
                <p>{zoneDraft.name} • {zoneDraft.active ? t("مفعلة") : t("متوقفة")}</p>
                {selected && <p>{copy("المحفوظ","Saved")} • <bdi dir="ltr">{selected.lat}, {selected.lng}</bdi> • {selected.radiusMeters} m</p>}
                {confirming === "save" && <p>{copy("المقترح","Proposed")} • <bdi dir="ltr">{zoneDraft.lat}, {zoneDraft.lng}</bdi> • {zoneDraft.radiusMeters} m</p>}
                <div className="settings-attendance-v2-form-actions">
                  <button type="button" disabled={busy} className="dsv2-btn dsv2-btn--secondary" onClick={() => setConfirming("")}>{copy("إلغاء","Cancel")}</button>
                  <button type="button" disabled={!editable} className={confirming === "delete" ? "dsv2-btn dsv2-btn--danger" : "dsv2-btn dsv2-btn--primary"}
                    onClick={() => void submitZone()}>{confirming === "delete" ? copy("تأكيد الحذف","Delete zone") : copy("تأكيد الحفظ","Confirm save")}</button>
                </div>
              </section>
            ) : (
              <div className="settings-attendance-v2-form-actions">
                <button className="dsv2-btn dsv2-btn--primary" type="button" disabled={!editable || !dirty || !validDraft} onClick={() => setConfirming("save")}>
                  <FontAwesomeIcon icon={faSave} /> {t("حفظ المنطقة")}
                </button>
                {dirty ? (
                  <button className="dsv2-btn dsv2-btn--secondary" type="button" disabled={busy} onClick={() => selectZone(selected || zones[0])}>
                    {copy("إلغاء المسودة","Discard draft")}
                  </button>
                ) : (
                  <button className="dsv2-btn dsv2-btn--secondary" type="button" disabled={!hasAdminPower || busy || !!zonesError} onClick={() => selectZone()}>
                    <FontAwesomeIcon icon={faPlus} /> {t("منطقة جديدة")}
                  </button>
                )}
                {selected && <button className="dsv2-btn dsv2-btn--danger" type="button" disabled={!editable || dirty} onClick={() => setConfirming("delete")}>
                  <FontAwesomeIcon icon={faTrash} /> {t("حذف")}
                </button>}
              </div>
            )}
            {message && <p role="status">{message}</p>}
          </div>

          <aside className="settings-attendance-v2-zones-list">
            <div className="settings-attendance-v2-zones-list__head">
              <div>
                <strong>{t("المناطق المحفوظة")}</strong>
                <small>{copy("نطاقات خادم الحضور","Attendance zones")}</small>
              </div>
              <button className="dsv2-btn dsv2-btn--secondary dsv2-btn--sm" type="button" disabled={busy || dirty || !!confirming} onClick={() => void loadZones()}>
                <FontAwesomeIcon icon={faRotateRight} /> {t("تحديث")}
              </button>
            </div>

            {zonesError ? (
              <DashboardErrorStateV2
                title={t("تعذر قراءة مناطق العمل")}
                description={zonesError}
                compact
              />
            ) : zonesLoading ? (
              <div className="settings-attendance-v2-zones-loading">
                <DashboardSkeletonV2 lines={3} width="100%" />
              </div>
            ) : zones.length ? (
              zones.map((zone) => (
                <article key={zone.id} aria-current={selected?.id === zone.id} className={`settings-attendance-v2-zone ${zone.active ? "is-active" : ""}`}>
                  <div className="settings-attendance-v2-zone__copy">
                    <div className="settings-attendance-v2-zone__title-row">
                      <strong>{zone.name}</strong>
                      <span className={`dsv2-badge ${zone.active ? "dsv2-badge--success" : ""}`}>
                        {zone.active ? t("مفعلة") : t("متوقفة")}
                      </span>
                    </div>
                    <small>ID: {zone.id}</small>
                    <span dir="ltr">{zone.lat.toFixed(7)}, {zone.lng.toFixed(7)}</span>
                    <span>{copy("نصف القطر","Radius")} {zone.radiusMeters} {language === "en" ? "m" : "م"}</span>
                  </div>
                  <div className="settings-attendance-v2-zone__actions">
                    <button type="button" className="dsv2-btn dsv2-btn--secondary dsv2-btn--sm" disabled={busy || dirty || !!confirming} onClick={() => selectZone(zone)}>
                      {copy("عرض النطاق","View zone")}
                    </button>
                  </div>
                </article>
              ))
            ) : (
              <DashboardEmptyStateV2
                title={t("لا توجد مناطق عمل")}
                description={t("أضف أول منطقة حتى يعمل تحقق GPS بشكل صحيح.")}
                tone="gold"
                compact
              />
            )}
          </aside>
        </div>
      </section>

      <section className="dsv2-card dsv2-card--padded settings-attendance-v2-savebar">
        <div>
          <strong>{t("تطبيق إعدادات الحضور")}</strong>
          <p>{copy("احفظ تعديلات المنطقة أو ألغها أولًا. زر الإعدادات يخص سياسة الحضور فقط.","Save or discard zone edits first. Settings apply only to attendance policy.")}</p>
        </div>
        <div className="settings-attendance-v2-savebar__actions">
          <button className="dsv2-btn dsv2-btn--secondary" type="button" disabled={busy || dirty || !!confirming} onClick={() => void load()}>
            <FontAwesomeIcon icon={faRotateRight} /> {t("تحديث")}
          </button>
          <button className="dsv2-btn dsv2-btn--primary" type="button" disabled={!hasAdminPower || busy || dirty || !!confirming} onClick={saveSettings}>
            <FontAwesomeIcon icon={faSave} /> {saving ? t("جاري الحفظ...") : t("حفظ إعدادات الحضور")}
          </button>
        </div>
      </section>
    </main>
  );
}
