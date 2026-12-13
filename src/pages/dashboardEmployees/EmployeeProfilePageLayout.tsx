import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faArrowLeft, faArrowRight, faFolderOpen, faUserSlash } from "@fortawesome/free-solid-svg-icons";
import { createPortal } from "react-dom";
import EmployeeAvatar from "../../components/EmployeeAvatar";
import {
  WorkspaceMetricV2,
  WorkspaceStatusBadgeV2,
} from "../../components/dashboard-v2/employee-workspace/EmployeeWorkspacePrimitivesV2";
import { normalizeSpecialties } from "./shared";
import type { EmployeeEditorModalProps } from "./EmployeeEditorModal";
import { useEmployeeLanguage } from "./employeeLanguage";

export default function EmployeeProfilePageLayout(props: EmployeeEditorModalProps) {
  const { language, direction, t, tr } = useEmployeeLanguage();
  if (!props.isOpen || !props.editId || !props.editingStaff) return null;

  const employeeName = String(props.editingStaff.name || props.name || "").trim();
  const serviceCount = normalizeSpecialties(props.editingStaff.specialties).length;
  const tabs = props.detailTabs || [];
  const activeTab = tabs.find((tab) => tab.key === props.activeTab);
  const activeLabel = activeTab?.label || t("البيانات الأساسية");
  const activeHint = activeTab?.hint || t("إدارة بيانات الموظفة");
  const hasUnsavedChanges = props.canManage && !!props.hasUnsavedChanges;
  const showSavebar = props.canManage && (hasUnsavedChanges || props.saving);

  const handleCancel = () => {
    (props.onCancelEdit || props.onClose)?.();
  };

  const handleSave = () => {
    props.onSave?.();

    // Validation messages are rendered near the top of the employee page.
    // If save is rejected before the async write begins, surface that message
    // instead of making the fixed save button look unresponsive.
    window.setTimeout(() => {
      const alert = document.querySelector<HTMLElement>(
        ".dsv2-employees-page .employees-v2-alert[role='alert']"
      );
      if (!alert || !String(alert.textContent || "").trim()) return;
      alert.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 80);
  };

  const savebar = showSavebar ? (
    <div className="dashboard-v2 dsv2-page dsv2-floating-root employees-v2-savebar-root">
      <footer className="dsv2-ew-savebar employees-v2-profile-savebar" data-dirty={showSavebar ? "true" : "false"}>
        <div className="dsv2-ew-savebar__status">
          <span className="dsv2-ew-savebar__dot" aria-hidden="true" />
          <div>
            <strong>{props.saving ? t("جاري حفظ التغييرات") : t("توجد تعديلات غير محفوظة")}</strong>
            <small>
              {props.saving
                ? t("يتم الآن تثبيت بيانات الموظفة في المصدر الرئيسي.")
                : t("اضغط حفظ التغييرات لتثبيت القيم الحالية.")}
            </small>
          </div>
        </div>

        {props.actionError ? <div role="alert" style={{ color: "#b91c1c", fontWeight: 600 }}>{props.actionError}</div> : null}
<div className="dsv2-ew-savebar__actions">
          <button
            className="dsv2-btn dsv2-btn--secondary"
            type="button"
            onClick={handleCancel}
            disabled={props.saving || !showSavebar}
            data-dsv2-ignore-dirty="true"
          >
            {t("إلغاء التعديلات")}
          </button>

          {showSavebar ? (
            <button
              className="dsv2-btn dsv2-btn--primary"
              type="button"
              onClick={handleSave}
              disabled={props.saving}
              data-dsv2-ignore-dirty="true"
            >
              {props.saving ? t("جاري الحفظ...") : t("حفظ التغييرات")}
            </button>
          ) : null}
        </div>
      </footer>
    </div>
  ) : null;
  const savebarPortal =
    !savebar || typeof document === "undefined"
      ? savebar
      : createPortal(savebar, document.body);

  return (
    <section
      className="dsv2-employee-workspace employees-v2-profile employees-v2-profile--workspace"
      dir={direction}
      aria-label={tr(`ملف الموظفة ${employeeName || "موظفة"}`, `Staff profile ${employeeName || "Staff member"}`)}
    >
      <nav className="employees-v2-breadcrumb" aria-label={t("مسار التنقل")}>
        <button type="button" onClick={props.onClose}>{t("الموظفات")}</button>
        <span>/</span>
        <b>{employeeName || t("موظفة")}</b>
        <span>/</span>
        <strong>{activeLabel}</strong>
      </nav>

      <header className="dsv2-card dsv2-card--padded dsv2-ew-profile-head">
        <div className="dsv2-ew-profile-head__identity">
          <EmployeeAvatar
            className="dsv2-ew-avatar employees-v2-profile__avatar"
            src={props.editingStaff.avatarUrl}
            name={employeeName || t("موظفة")}
            alt={employeeName ? tr(`صورة ${employeeName}`, `${employeeName} photo`) : t("صورة الموظفة")}
            loading="eager"
          />

          <div>
            <div className="dsv2-ew-profile-head__name-row">
              <h2>{employeeName || t("موظفة")}</h2>
              {props.selectedEmployeeStatusLabel ? (
                <WorkspaceStatusBadgeV2 tone="success">
                  {props.selectedEmployeeStatusLabel}
                </WorkspaceStatusBadgeV2>
              ) : null}
              {!props.canManage ? <WorkspaceStatusBadgeV2>{t("عرض فقط")}</WorkspaceStatusBadgeV2> : null}
            </div>

            <div className="dsv2-ew-profile-head__meta">
              <span>{t("ملف موظفة فعلي")}</span>
              <span>{serviceCount > 0 ? tr(`${serviceCount} خدمة مرتبطة`, `${serviceCount} linked services`) : t("بدون خدمات مرتبطة")}</span>
              <span>{activeLabel}</span>
            </div>
          </div>
        </div>

        <div className="dsv2-ew-profile-head__summary" aria-label={t("ملخص الموظفة")}>
          <WorkspaceMetricV2
            label={t("الحالة")}
            value={props.selectedEmployeeStatusLabel || t("غير محددة")}
            tone="success"
          />
          <WorkspaceMetricV2
            label={t("الخدمات")}
            value={serviceCount}
            note={t("خدمة مرتبطة")}
            tone="gold"
          />
          <WorkspaceMetricV2
            label={t("القسم الحالي")}
            value={activeLabel}
            note={t("بيانات فعلية")}
          />
        </div>
      </header>

      <div className="dsv2-ew-intro employees-v2-profile__workspace-intro">
        <div>
          <span className="dsv2-ew-intro__eyebrow">{t("مساحة الموظفة")}</span>
          <h1>{activeLabel}</h1>
          <p>{activeHint}</p>
        </div>

        <div className="employees-v2-profile__workspace-actions">
          {props.canManage && props.canDelete && props.onDelete ? (
            <button
              className="dsv2-btn dsv2-btn--danger"
              type="button"
              onClick={props.onDelete}
              disabled={props.saving}
              data-dsv2-ignore-dirty="true"
            >
              <FontAwesomeIcon icon={faUserSlash} />
              {t("إنهاء الخدمة")}
            </button>
          ) : null}

          <button className="dsv2-btn dsv2-btn--secondary" type="button" onClick={props.onClose}>
            <FontAwesomeIcon icon={language === "en" ? faArrowLeft : faArrowRight} />
            {t("العودة إلى الموظفات")}
          </button>
        </div>
      </div>

      <nav className="dsv2-ew-tabs" role="tablist" aria-label={t("أقسام ملف الموظفة")}>
        {tabs.map((tab, index) => {
          const isActive = props.activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              className="dsv2-ew-tab"
              data-active={isActive ? "true" : "false"}
              aria-selected={isActive}
              onClick={() => props.onDetailTabChange?.(tab.key)}
            >
              <span className="dsv2-ew-tab__number" aria-hidden="true">{index + 1}</span>
              {tab.icon ? <FontAwesomeIcon icon={tab.icon} /> : null}
              <span className="dsv2-ew-tab__label">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Mobile: direct, permission-filtered icon navigation rather than a select menu. */}
      <nav className="dsv2-ew-mobile-icon-tabs" role="tablist" aria-label={t("أقسام ملف الموظفة")}>
        {tabs.map((tab) => {
          const isActive = props.activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              className="dsv2-ew-mobile-icon-tab"
              data-active={isActive ? "true" : "false"}
              aria-selected={isActive}
              aria-label={tab.label}
              title={tab.label}
              onClick={() => props.onDetailTabChange?.(tab.key)}
            >
              <span className="dsv2-ew-mobile-icon-tab__icon" aria-hidden="true">
                <FontAwesomeIcon icon={tab.icon || faFolderOpen} />
              </span>
              <span className="dsv2-ew-mobile-icon-tab__label">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      <main className="dsv2-ew-content" aria-label={activeLabel}>
        <fieldset
          className={`employees-v2-profile__fieldset ${!props.canManage ? "is-readonly" : ""}`}
          disabled={!props.canManage}
        >
          <div
            className="employees-v2-profile__body"
            data-section-label={activeLabel}
            data-section-hint={activeHint}
          >
            {props.children}
          </div>
        </fieldset>
      </main>

      {savebarPortal}
    </section>
  );
}