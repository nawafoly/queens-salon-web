export const CORE_ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  "core_payroll:attendance_policy_locked_evidence": "لا يمكن تعديل أدلة سياسة الحضور المرتبطة بمسيرة مالية مقفلة. راجع المسيرة من المسار المالي المعتمد.",
  "core_payroll:attendance_policy_revision_mismatch": "تغير إصدار سياسة الحضور منذ احتساب المسيرة. حدّث البيانات وأعد الحساب قبل الاعتماد.",
  "core_payroll:attendance_policy_revision_required": "تعذر التحقق من إصدار سياسة الحضور. أعد تحميل بيانات المسيرة وراجع السياسة المعتمدة.",
  "core_payroll:attendance_policy_snapshot_invalid": "نسخة سياسة الحضور المرتبطة بالمسيرة غير صالحة. راجع البيانات وأعد احتساب المسيرة.",
  "core_payroll:attendance_policy_snapshot_required": "نسخة سياسة الحضور المطلوبة للاعتماد غير موجودة. أعد احتساب المسيرة قبل المتابعة.",
  "core_payroll:direct_payment_review_stale": "تغيّرت المسودة أو المبالغ. حدّث المسيرة وراجع حالة الصرف قبل حفظ المسودة مجددًا.",
  "core_payroll:direct_payment_date_changed": "تغيّر اليوم بتوقيت الرياض. أغلق النافذة وراجع تاريخ الصرف الفعلي.",
  "core_payroll:direct_payment_evidence_required": "راجع المسودة وأدخل مرجع الصرف الفعلي.",
  "core_payroll:direct_payment_disabled": "الصرف المباشر غير مفعّل لهذه المنشأة. حدّث الصفحة لمراجعة السياسة.",
  "core_payroll:standalone_approval_disabled": "سياسة المنشأة تجمع الاعتماد والصرف. حدّث الصفحة لمراجعة الخيارات.",
  "core_payroll:invalid_draft_transition": "لا يمكن حفظ بيانات اعتماد أو صرف ضمن مسودة.",
  "core_payroll:preview_unavailable": "تعذر التحقق من حساب الراتب. أعد تحميل بيانات المسيرة قبل الحفظ أو الاعتماد.",
  "core_payroll:advance_deduction_mismatch": "أقساط السلف المجدولة لا تطابق خصم المسيرة الحالي. أعد الحساب قبل تسجيل الدفع.",
  "core_payroll:already_approved": "هذه المسيرة معتمدة بالفعل ولا تحتاج تسجيل اعتماد متأخر.",
  "core_payroll:attendance_policy_mismatch": "سياسة الحضور في مسودة الراتب لا تطابق سياسة الموظف الحالية. أعد حساب المسيرة.",
  "core_payroll:gosi_classification_required": "إعداد التأمينات غير مكتمل لهذه الفترة. أكمل تصنيف GOSI وتاريخ السريان ثم أعد حساب المسيرة.",
  "core_payroll:gosi_employee_deduction_mismatch": "قيم GOSI في المسودة لا تطابق Snapshot التأمينات. أعد حساب المسيرة قبل الاعتماد.",
  "core_payroll:gosi_employer_contribution_mismatch": "قيم GOSI في المسودة لا تطابق Snapshot التأمينات. أعد حساب المسيرة قبل الاعتماد.",
  "core_payroll:gosi_gcc_extension_policy_required": "الموظفة مصنفة خليجية، وسياسة مد الحماية الخليجية غير مفعلة بعد. لا يمكن الاعتماد حتى استكمالها.",
  "core_payroll:gosi_not_effective_for_payroll_period": "تصنيف GOSI الحالي غير ساري على فترة هذا المسير. راجع تاريخ السريان قبل الاعتماد.",
  "core_payroll:gosi_policy_mismatch": "Snapshot التأمينات في المسودة لا يطابق تصنيف GOSI الحالي. أعد حساب المسيرة.",
  "core_payroll:gosi_snapshot_required": "إعداد التأمينات غير مكتمل لهذه الفترة. أكمل تصنيف GOSI وتاريخ السريان ثم أعد حساب المسيرة.",
  "core_payroll:historical_settlement_date_future": "تاريخ التسوية لا يمكن أن يكون في المستقبل.",
  "core_payroll:historical_settlement_direction_mismatch": "اتجاه التسوية لا يطابق الفرق المالي الحالي.",
  "core_payroll:historical_settlement_exceeds_outstanding": "مبلغ التسوية أكبر من الفرق المالي المتبقي.",
  "core_payroll:historical_settlement_reason_required": "سبب التسوية اللاحقة مطلوب.",
  "core_payroll:historical_settlement_void_reason_required": "سبب إلغاء التسوية مطلوب.",
  "core_payroll:invalid_partial_deduction_deferral_amount": "مبلغ التأجيل يجب أن يكون أكبر من صفر.",
  "core_payroll:late_approval_amount_invalid": "المبلغ المعتمد فعليًا غير صالح.",
  "core_payroll:late_approval_date_must_be_past": "الاعتماد المتأخر يقبل تاريخًا سابقًا فقط. لاعتماد اليوم استخدم زر اعتماد العادي.",
  "core_payroll:late_approval_date_outside_period": "تاريخ الاعتماد الفعلي يجب أن يكون داخل شهر المسيرة نفسها.",
  "core_payroll:late_approval_invalid_status": "حالة هذه المسيرة لا تسمح بتسجيل اعتماد متأخر.",
  "core_payroll:late_approval_reason_required": "سبب التسجيل المتأخر مطلوب.",
  "core_payroll:no_historical_settlement_outstanding": "لا يوجد فرق مالي متبقٍ على هذه الفترة المقفلة.",
  "core_payroll:historical_payment_date_invalid": "أدخل تاريخ التحويل الفعلي الصحيح؛ لا يجوز أن يكون مستقبليًا أو قبل شهر المسيرة.",
  "core_payroll:historical_payment_amount_mismatch": "مبلغ الصرف الفعلي لا يطابق صافي المسيرة المعتمدة. راجع الفروق قبل تسجيل الدفع.",
  "core_payroll:historical_payment_evidence_required": "سبب التسجيل ومرجع إثبات الصرف مطلوبان.",
  "core_payroll:historical_payment_already_recorded": "الراتب مسجل كمدفوع ببيانات مختلفة. راجع سجل التدقيق ولا تكرر التحصيل.",
  "core_payroll:not_approved": "لا يمكن تسجيل الراتب كمدفوع قبل اعتماده.",
  "core_payroll:not_paid": "لا يمكن إلغاء تسجيل الدفع لأن الراتب غير مسجل كمدفوع.",
  "core_payroll:obligation_deduction_class_required": "يوجد خصم غير مصنف نظاميًا. أكمل تصنيف الخصم قبل اعتماد المسيرة.",
  "core_payroll:obligation_deduction_evidence_required": "يوجد خصم يحتاج مستندًا أو مرجع إثبات. أكمل بيانات الإثبات قبل اعتماد المسيرة.",
  "core_payroll:paid_reopen_not_allowed": "لا يمكن إعادة فتح راتب مدفوع. يحتاج ذلك مسار إلغاء دفع منفصل.",
  "core_payroll:partial_deduction_deferral_amount_invalid": "مبلغ التأجيل يجب أن يكون أكبر من صفر.",
  "core_payroll:partial_deduction_deferral_exceeds_available_deductions": "المبلغ المطلوب أكبر من الخصومات المتاحة للتأجيل. التأمينات والاستقطاعات النظامية لا تدخل ضمن المبلغ القابل للتأجيل.",
  "core_payroll:partial_deduction_deferral_idempotency_conflict": "تغيرت بيانات طلب التأجيل أثناء الحفظ. أغلق النافذة وافتحها من جديد.",
  "core_payroll:partial_deduction_deferral_reason_required": "سبب تأجيل الخصم مطلوب.",
  "core_payroll:partial_deduction_deferral_target_must_be_future": "شهر التحصيل يجب أن يكون بعد شهر المسيرة الحالية.",
  "core_payroll:payment_advance_settlement_incomplete": "لم تكتمل تسوية أقساط السلفة مع تسجيل الدفع. لم يتم اعتماد الحالة كعملية مكتملة.",
  "core_payroll:payment_concurrent_mutation": "تغيّرت حالة الراتب أثناء تسجيل الدفع. حدّث الصفحة وتحقق من حالة المسيرة.",
  "core_payroll:payment_reversal_advance_incomplete": "لم تكتمل إعادة أقساط السلفة بعد إلغاء الدفع.",
  "core_payroll:payment_reversal_concurrent_mutation": "تغيّرت حالة الراتب أثناء إلغاء الدفع. حدّث الصفحة وتحقق من حالة المسيرة.",
  "core_payroll:payment_reversal_obligation_cancelled": "لا يمكن عكس الدفع لأن أحد التزامات الراتب المرتبطة أُلغي بعد الدفع.",
  "core_payroll:payment_reversal_obligation_incomplete": "لم تكتمل إعادة التزامات الراتب بعد إلغاء الدفع.",
  "core_payroll:payment_reversal_reason_required": "سبب إلغاء تسجيل الدفع مطلوب.",
  "core_payroll:payroll_attendance_exemption_reason_required": "سبب الإعفاء من البصمة مطلوب قبل اعتماد الراتب.",
  "core_payroll:payroll_attendance_incomplete": "لا يمكن اعتماد الراتب قبل مراجعة البصمات الناقصة.",
  "core_payroll:payroll_attendance_unconfirmed": "لا يمكن اعتماد الراتب قبل تأكيد ربط الحضور بالموظفة.",
  "core_payroll:reconciled_overtime_hours_mismatch": "بيانات العمل الإضافي تغيرت أو لا تطابق المصدر المعتمد. أعد حساب المسيرة ثم حاول مرة أخرى.",
  "core_payroll:reconciled_overtime_snapshot_stale": "بيانات العمل الإضافي تغيرت أو لا تطابق المصدر المعتمد. أعد حساب المسيرة ثم حاول مرة أخرى.",
  "core_payroll:reconciled_overtime_value_formula_mismatch": "بيانات العمل الإضافي تغيرت أو لا تطابق المصدر المعتمد. أعد حساب المسيرة ثم حاول مرة أخرى.",
  "core_payroll:reopen_has_applied_downstream_carryover": "لا يمكن إعادة فتح هذه المسيرة لأن فرقًا منها تم تطبيقه بالفعل في مسيرة لاحقة. يجب معالجة المسيرة اللاحقة أولًا.",
  "core_payroll:reopen_has_recorded_historical_settlement": "لا يمكن إعادة فتح هذه المسيرة لأن عليها تسوية تاريخية مدفوعة/محصلة. ألغِ التسوية المسجلة أولًا ثم أعد المحاولة.",
  "core_payroll:setup_incomplete": "لا يمكن اعتماد الراتب قبل إكمال بيانات الراتب.",
  "payroll_attendance_exemption_reason_required": "سبب الإعفاء من البصمة مطلوب قبل اعتماد الراتب.",
  "payroll_attendance_incomplete": "لا يمكن اعتماد الراتب قبل مراجعة البصمات الناقصة.",
  "payroll_attendance_unconfirmed": "لا يمكن اعتماد الراتب قبل تأكيد ربط الحضور بالموظفة.",
  "payroll_gosi_unconfigured": "إعداد التأمينات غير مكتمل لهذه الفترة. أكمل تصنيف GOSI وتاريخ السريان ثم أعد حساب المسيرة.",
  "payroll_late_approval_entry_must_be_saved": "احفظ مسودة راتب الموظفة أولًا قبل تسجيل اعتماد متأخر.",
  "payroll_not_approved": "لا يمكن تسجيل الراتب كمدفوع قبل اعتماده.",
  "payroll_not_paid": "لا يمكن إلغاء تسجيل الدفع لأن الراتب غير مسجل كمدفوع.",
  "payroll_paid_reopen_not_allowed": "لا يمكن إعادة فتح راتب مدفوع. يحتاج ذلك مسار إلغاء دفع منفصل.",
  "payroll_payment_reversal_entry_must_be_saved": "لا يمكن إلغاء تسجيل الدفع لسجل غير محفوظ.",
  "payroll_payment_reversal_reason_required": "سبب إلغاء تسجيل الدفع مطلوب.",
  "payroll_reopen_reason_required": "سبب إعادة فتح الراتب مطلوب.",
  "payroll_setup_incomplete": "لا يمكن اعتماد الراتب قبل إكمال بيانات الراتب.",
  "manual_payroll_item_amount_required": "مبلغ البند اليدوي يجب أن يكون أكبر من صفر.",
  "manual_payroll_item_reason_required": "سبب البند اليدوي مطلوب.",
  "payroll_entry_not_saved": "يجب حفظ مسودة الراتب قبل تنفيذ هذا الإجراء.",
  "core_payroll:reconciled_overtime_value_mismatch": "قيمة العمل الإضافي لا تطابق الأدلة المعتمدة. أعد حساب المسيرة قبل الاعتماد.",
  "core_payroll:approval_snapshot_immutable": "لا يمكن تعديل أو حذف نسخة اعتماد مالي محفوظة. راجع سجل الاعتماد واستخدم المسار المالي المعتمد.",
  "core_payroll:approval_snapshot_duplicate": "توجد نسخة اعتماد مالي مسجلة بالفعل. حدّث البيانات وتحقق من حالة المسيرة قبل إعادة المحاولة.",
  "core_payroll:carryover_concurrent_mutation": "تغيرت بيانات التسوية المالية أثناء التنفيذ. حدّث بيانات المسيرة وراجع التسويات قبل إعادة المحاولة.",
  "core_payroll:carryover_authority_mismatch": "بيانات التسوية المرحّلة لا تطابق الأدلة المالية المعتمدة. راجع المسيرة قبل المتابعة.",
  "core_payroll:approval_concurrent_mutation": "تغيرت حالة المسيرة أثناء الاعتماد. حدّث الصفحة وتحقق من الحالة الحالية.",
  "core_payroll:late_approval_concurrent_mutation": "تغيرت حالة المسيرة أثناء تسجيل الاعتماد المتأخر. حدّث الصفحة وتحقق من الاعتماد المسجل قبل المحاولة مرة أخرى.",
  "core_payroll:approval_evidence_incomplete": "أدلة الاعتماد المالي غير مكتملة. راجع بيانات المسيرة وأعد احتسابها قبل الاعتماد.",
  "core_payroll:payroll_financial_evidence_conflict": "توجد أدلة مالية متعارضة في المسيرة. راجع سجلات الحضور والإجازات والخصومات قبل الاعتماد.",
  "core_payroll:approval_snapshot_missing": "تعذر العثور على نسخة الاعتماد المالي الموثوقة. يلزم مراجعة المسيرة قبل المتابعة.",
  "core_payroll:reopen_concurrent_mutation": "تغيرت حالة المسيرة أثناء إعادة الفتح. حدّث الصفحة وتحقق من حالتها قبل إعادة المحاولة.",
  "core_payroll:transaction_guard_conflict": "تغيرت البيانات المالية أثناء تنفيذ العملية. حدّث المسيرة وتحقق من حالتها قبل إعادة المحاولة.",
  "core_api:idempotency_key_reused": "تعذر إعادة تنفيذ العملية لأن معرّفها استُخدم لطلب مختلف. حدّث البيانات وحاول من جديد.",
  "core_api:idempotency_in_progress": "العملية نفسها ما زالت قيد التنفيذ. انتظر لحظة ثم حدّث البيانات قبل إعادة المحاولة.",
  "core_api:invalid_idempotency_key": "معرّف العملية غير صالح. أعد المحاولة.",
  "core_api:invalid_response": "تعذر التحقق من استجابة الخدمة الأساسية. حاولي مرة أخرى.",
  "core_payroll:settlement_operation_evidence_mismatch": "تعذر تنفيذ التسوية لعدم تطابق أدلة العملية المالية.",
  "core_payroll:settlement_operation_immutable": "لا يمكن تعديل سجل عملية التسوية المالية المحمي.",
  "core_auth:tenant_mismatch": "الطلب يحاول الوصول إلى مساحة مؤسسة مختلفة. تم رفض العملية.",
  "core_auth:tenant_context_required": "الطلب يحاول الوصول إلى مساحة مؤسسة مختلفة. تم رفض العملية.",
  "core_hr:employee_changed": "تغيرت بيانات الموظفة من جهاز أو جلسة أخرى. تم إيقاف الحفظ لمنع الكتابة فوق التعديل الأحدث. أعد تحميل البيانات ثم راجع تعديلك.",
  "core_hr:employee_write_precondition_required": "تعذر الحفظ لأن نسخة الموظفة التي تعدلها غير مؤكدة. أعد فتح ملف الموظفة قبل الحفظ.",
  "core_api:offline": "غير متصل بالإنترنت. تم إيقاف الحفظ حتى عودة الاتصال.",
  "core_api:network_unavailable": "تعذر الاتصال بالخدمة الأساسية. تحقق من الشبكة وحاول مرة أخرى.",
  "core_api:write_outcome_unknown": "انقطع الاتصال أثناء الحفظ. نتيجة آخر عملية غير مؤكدة؛ لا تعد الحفظ قبل إعادة مزامنة البيانات.",
  "core_payroll:deduction_reason_required": "اكتب سبب الخصم أو قرار التأجيل قبل المتابعة.",
  "core_payroll:deduction_amount_required": "اكتب مبلغًا أكبر من صفر.",
  "core_payroll:employer_loan_deduction_cap_exceeded": "تعذر اعتماد المسيرة لأن قسط أو استقطاع سلفة جهة العمل يتجاوز الحد النظامي البالغ 10% من أجر الاستحقاق لهذه المسيرة. راجع أقساط السلفة أو أجّل القسط ثم أعد الاعتماد.",
  "core_payroll:salary_advance_deferral_source_payroll_locked": "لا يمكن تأجيل قسط سلفة من مسير راتب معتمد أو مدفوع.",
  "core_payroll:salary_advance_deferral_target_payroll_locked": "لا يمكن جدولة قسط السلفة على مسير راتب معتمد أو مدفوع.",
  "core_payroll:salary_advance_deferral_source_period_locked": "فترة قسط السلفة المصدر مقفلة ولا تقبل التأجيل.",
  "core_payroll:salary_advance_deferral_target_period_locked": "فترة تحصيل قسط السلفة المختارة مقفلة ولا تقبل التأجيل.",
  "core_payroll:partial_deduction_deferral_source_payroll_locked": "لا يمكن تأجيل خصم من مسير راتب معتمد أو مدفوع.",
  "core_payroll:partial_deduction_deferral_target_payroll_locked": "لا يمكن نقل الخصم إلى مسير راتب معتمد أو مدفوع.",
  "core_payroll:partial_deduction_deferral_period_locked": "فترة مصدر الخصم أو فترة تحصيله مقفلة ولا تقبل التأجيل.",
  "core_payroll:deduction_classification_payroll_locked": "لا يمكن تعديل تصنيف خصم في مسير راتب معتمد أو مدفوع.",
  "core_payroll:deduction_override_payroll_locked": "لا يمكن تعديل استثناء الخصم في مسير راتب معتمد أو مدفوع.",
  "core_payroll:recurring_deduction_overlaps_locked_payroll": "يتداخل الخصم المتكرر مع مسير راتب معتمد أو مدفوع. عدّلي فترة الخصم.",
  "core_employee_request:salary_advance_installment_cap_exceeded": "جدول أقساط السلفة يتجاوز حد الاستقطاع النظامي 10%. زِد عدد الأقساط أو خفّض المبلغ المعتمد.",
  "core_payroll:aggregate_deduction_cap_exceeded": "تعذر اعتماد المسيرة لأن إجمالي الخصومات المحمية يتجاوز الحد النظامي الإجمالي المسموح لهذه المسيرة. راجع تفاصيل الخصومات قبل الاعتماد.",
  "core_payroll:judicial_deduction_cap_exceeded": "تعذر اعتماد المسيرة لأن استقطاعًا قضائيًا يتجاوز الحد المسموح له حسب أمر التنفيذ المسجل. راجع مبلغ الاستقطاع ومرجع الأمر القضائي.",
  "core_payroll:deduction_legal_class_required": "يوجد خصم غير مصنف نظاميًا. حدّد نوع الخصم قبل اعتماد المسيرة.",
  "core_payroll:deduction_evidence_reference_required": "يوجد خصم يحتاج مستندًا أو مرجع إثبات قبل اعتماد المسيرة.",
  "core_payroll:written_consent_reference_required": "يوجد خصم يتطلب مرجع موافقة خطية قبل اعتماد المسيرة.",
  "core_payroll:employee_not_active": "لا يمكن اعتماد المسيرة لأن الموظفة غير نشطة في Core لهذه الفترة.",
  "core_payroll:historical_audit_immutable": "لا يمكن تعديل سجل تدقيق إعدادات الرواتب التاريخية أو حذفه.",
  "core_payroll:historical_employee_missing": "لم يتم العثور على السجل الوظيفي للموظفة المعنية.",
  "core_payroll:historical_identity_immutable": "لا يمكن تغيير الموظفة أو المنشأة أو الشهر المرتبط بإعداد الراتب التاريخي.",
  "core_payroll:historical_revision_invalid": "تم تغيير إعدادات الراتب التاريخي. أعد تحميل البيانات والمعاينة قبل المتابعة.",
  "core_payroll:historical_settings_delete_forbidden": "لا يمكن حذف إعدادات الراتب التاريخي. استخدم التصحيح الموثق عند الحاجة.",
  "core_payroll:historical_settings_locked": "لا يمكن تعديل إعدادات راتب شهر معتمد أو مدفوع.",
  "core_payroll:historical_month_invalid": "شهر الراتب المحدد غير صالح.",
  "core_payroll:historical_identity_invalid": "بيانات تعريف الموظفة أو المنشأة غير صالحة.",
  "core_payroll:historical_identity_mismatch": "إعدادات الراتب التاريخي لا تطابق الموظفة أو المنشأة أو الشهر المحدد.",
  "core_payroll:historical_settings_invalid": "إعدادات الراتب التاريخي غير صالحة.",
  "core_payroll:historical_salary_invalid": "تحقق من الراتب الأساسي والبدلات وأدخل مبالغ مالية صحيحة.",
  "core_payroll:historical_reason_required": "يجب إدخال سبب واضح لتصحيح إعدادات الراتب التاريخي.",
  "core_payroll:employee_not_payroll_eligible": "تعذرت عملية الراتب: الراتب الأساسي المسجل للموظفة في Core غير محدد أو لا يتجاوز صفرًا. راجع إعداد الراتب للموظفة المعنية.",
  "core_payroll:attendance_deferral_snapshot_stale": "تغيّر خصم الحضور بعد إنشاء التأجيل السابق. ألغِ التأجيل القديم ثم أعد إنشاءه بالمبلغ الحالي.",
  "core_payroll:obligation_snapshot_stale": "تغيّر جدول الخصومات والالتزامات بعد حساب المسودة. أعد حساب المسيرة.",
  "core_payroll:attendance_deferral_target_must_be_future": "شهر تحصيل خصم الحضور يجب أن يكون بعد شهر الخصم الأصلي.",
  "core_payroll:attendance_deferral_source_payroll_locked": "لا يمكن تأجيل خصم حضور من مسير معتمد أو مدفوع.",
  "core_payroll:attendance_deferral_target_payroll_locked": "شهر التحصيل المختار يحتوي مسيرًا معتمدًا أو مدفوعًا. اختر شهرًا آخر.",
  "core_payroll:attendance_deferral_period_locked": "فترة المصدر أو شهر التحصيل مقفلة ولا تقبل التأجيل.",
  "core_payroll:attendance_deduction_not_present": "لا يوجد خصم حضور حالي قابل للتأجيل لهذه الموظفة.",
  "core_payroll:attendance_deferral_idempotency_conflict": "يوجد تأجيل حضور سابق يتعارض مع الطلب الحالي. حدّث البيانات وراجع سجل الالتزامات.",
  "core_payroll:obligation_target_payroll_locked": "لا يمكن تعديل تحصيل شهر له مسير معتمد أو مدفوع.",
  "core_payroll:attendance_obligation_requires_canonical_path": "خصم الحضور التلقائي يجب إدارته من مسار تأجيل خصم الحضور في الرواتب.",
  "core_employee_request:version_conflict": "تم تحديث الطلب أثناء فتحه. تم رفض العملية لحماية البيانات من التعارض. حدّث تفاصيل الطلب ثم أعد الإجراء.",
  "core_employee_request:invalid_transition": "حالة الطلب الحالية لا تسمح بهذا الإجراء. أعد تحميل الطلب وراجع حالته.",
  "core_employee_request:insufficient_leave_balance": "رصيد الإجازة المتاح لا يكفي لتنفيذ هذه الإجازة.",
  "core_employee_request:insufficient_annual_leave_balance": "رصيد الإجازة السنوية لا يغطي عدد الأيام المطلوب تعويضها. لم يتم تنفيذ أي صرف أو خصم.",
  "core_employee_request:annual_leave_three_day_notice": "يجب تقديم طلب الإجازة السنوية قبل بدايتها بثلاثة أيام تقويمية على الأقل.",
  "core_annual_leave:service_start_date_required": "لا يمكن تنفيذ الإجازة السنوية لأن تاريخ بداية العمل غير مسجل في ملف الموظفة. يجب تسجيل تاريخ بداية العمل الفعلي أولاً.",
  "core_employee_request:attendance_record_not_found": "لم يتم العثور على بصمة حضور أو انصراف مطابقة للموظفة في التاريخ والوقت المحددين. تأكد من التاريخ والوقت الحالي، أو اختر «إضافة بصمة» بدل «تعديل بصمة» إذا لم يوجد سجل سابق.",
  "core_employee_request:cannot_cancel_executed": "لا يمكن إلغاء الطلب لأن الإدارة بدأت تنفيذه بالفعل. أُغلقت نافذة الإلغاء وتم تحديث حالة الطلب الحالية.",
  "core_employee_request:execute_requires_approval": "لا يمكن بدء تنفيذ الطلب قبل اعتماده. حدّث الطلب وتأكد أن حالته «تمت الموافقة» ثم أعد المحاولة.",
  "core_employee_request:leave_overlap": "تعذر تنفيذ الإجازة لأن هناك إجازة معتمدة أخرى تتداخل مع نفس الفترة.",
  "core_employee_request:leave_effect_missing": "تعذر إلغاء الإجازة المنفذة لأن السجل التشغيلي المرتبط بها غير موجود. لم يتم إغلاق الطلب لحماية الرصيد والسجل المالي.",
  "core_employee_request:execution_not_ready": "الطلب غير جاهز للإكمال لأن أثر التنفيذ لم يُسجل بعد.",
  "core_employee_request:permission_overlap": "يوجد استئذان معتمد آخر يتداخل مع نفس الفترة.",
  "core_employee_request:overtime_overlap": "يوجد أوفرتايم مسجل للموظفة يتداخل مع نفس الفترة.",
  "core_employee_request:invalid_leave_range": "تاريخ نهاية الإجازة يجب ألا يسبق تاريخ البداية.",
  "core_employee_request:employee_link_required": "الحساب غير مربوط بملف موظفة.",
  "core_employee_request:employee_identity_mismatch": "تعذر التحقق من ربط الطلب بهوية الموظفة الحالية. حدّثي بيانات الدخول أو تواصلي مع إدارة الصالون.",
  "core_employee_request:employee_not_found": "تعذر العثور على ملف الموظفة داخل مساحة المؤسسة الحالية.",
  "core_employee_request:not_found": "الطلب غير موجود أو لا تملك صلاحية عرضه.",
  "core_employee_request:attendance_target_required": "حدد البصمة المطلوب تعديلها بإدخال الوقت الحالي الصحيح أو استخدم نوع إضافة بصمة.",
  "core_employee_request:invalid_requested_days": "عدد أيام الإجازة المطلوب تعويضها يجب أن يكون بين نصف يوم و60 يومًا وبزيادات نصف يوم.",
  "core_employee_request:employee_salary_required": "لا يمكن حساب التعويض لأن الراتب الأساسي غير مسجل في ملف الموظفة داخل Core.",
  "core_employee_request:payroll_entry_required": "لا يوجد مسير راتب مفتوح وقابل للتعديل للشهر المحدد. أنشئ أو افتح المسير أولًا ثم أعد التنفيذ.",
  "core_employee_request:salary_advance_payroll_locked": "لا يمكن جدولة السلفة على شهر راتبه معتمد أو مدفوع. اختر شهر استقطاع مفتوحًا.",
  "core_employee_request:salary_advance_request_amount_invalid": "مبلغ طلب السلفة غير صالح. راجعي المبلغ ثم أعيدي المحاولة.",
  "core_employee_request:salary_advance_approval_exceeds_request": "لا يمكن اعتماد مبلغ سلفة يتجاوز المبلغ المطلوب.",
  "core_employee_request:salary_advance_deduction_month_in_past": "لا يمكن جدولة استقطاع السلفة على شهر سابق. اختاري شهرًا حاليًا أو لاحقًا.",
  "core_employee_request:invalid_overtime_compensation_mode": "طريقة تعويض العمل الإضافي غير صالحة.",
  "core_employee_request:overtime_comp_time_consent_required": "يلزم تسجيل موافقة الموظفة قبل تحويل تعويض العمل الإضافي إلى رصيد وقت تعويضي.",
  "core_employee_request:execution_reference_missing": "تعذر إكمال التنفيذ لأن المرجع التشغيلي الأساسي لم يُسجل. أعد المحاولة بعد مراجعة السجل.",
  "core_employee_request:execution_recovery_requires_review": "تعذر استعادة التنفيذ تلقائيًا دون تجاوز السياسات أو الأدلة المتاحة. يلزم مراجعة الطلب قبل إعادة المحاولة.",
  "core_employee_request:financial_payment_acknowledgement_required": "يجب الموافقة على الإقرار قبل إرسال طلب الصرف المالي.",
  "core_employee_request:financial_payment_signature_required": "يجب توقيع طلب الصرف المالي بخط اليد قبل الإرسال.",
  "core_employee_request:financial_payment_not_applied": "تعذر تسجيل أثر طلب التعويض المالي. تحققي من حالة الطلب قبل إعادة المحاولة.",
  "core_employee_request:financial_payment_balance_ledger_missing": "تعذر العثور على سجل رصيد التعويض المالي المرتبط. راجعي الموارد البشرية قبل إعادة المحاولة.",
  "core_employee_request:leave_balance_deduction_failed": "تعذر تسجيل خصم رصيد الإجازة المرتبط بالتعويض المالي. تحققي من حالة الطلب قبل إعادة المحاولة.",
  "core_employee_request:leave_balance_marker_mismatch": "توجد مغايرة في سجل خصم رصيد الإجازة للتعويض المالي. راجعي الموارد البشرية قبل إعادة المحاولة.",
  "core_employee_request:salary_certificate_addressee_required": "اكتب الجهة الموجه إليها تعريف الراتب.",
  "core_employee_request:salary_certificate_reviewer_signature_required": "يجب توقيع تعريف الراتب بخط اليد قبل اعتماده.",
  "core_leave:leave_type_required": "يرجى اختيار نوع الإجازة.",
  "core_leave:invalid_leave_type": "نوع الإجازة المحدد غير صالح أو غير مدعوم. راجعي الخيارات المتاحة.",
  "core_leave:conflicting_leave_type": "توجد قيم متعارضة لنوع الإجازة. حدّثي الطلب وحددي نوعًا واحدًا.",
  "core_leave:not_found": "لا توجد إجازة معتمدة لهذه الموظفة في هذا اليوم.",
  "core_annual_leave:leave_not_found": "لا توجد إجازة سنوية معتمدة لهذا اليوم.",
  "core_annual_leave:insufficient_available_entitlement": "استحقاق الإجازة السنوية المتاح لا يكفي لتغطية مدة الإجازة المطلوبة.",
  "core_annual_leave:recall_cancel_insufficient_balance": "رصيد الإجازة السنوية المتاح لا يكفي لإلغاء الاستدعاء وإعادة الأيام إلى الرصيد.",
  "core_annual_leave:full_day_entitlement_days_required": "تتطلب هذه الإجازة احتساب استحقاقها بوحدات أيام كاملة.",
  "core_comp_time:insufficient_balance": "رصيد الاستحقاق الزمني المتاح لا يكفي لتنفيذ الطلب.",
  "core_comp_time:balance_state_missing": "تعذر تحميل حالة رصيد الوقت التعويضي. راجعي الموارد البشرية قبل إعادة المحاولة.",
  "core_leave:not_time_entitlement_leave": "نوع الإجازة هذا لا يستخدم رصيد الوقت التعويضي.",
  "core_leave:entitlement_minutes_required": "أدخلي مدة الاستحقاق الزمني المطلوبة بالدقائق.",
  "core_leave:weekly_rest_requires_single_full_day": "يجب أن يكون تعويض الراحة الأسبوعية يومًا كاملًا واحدًا.",
  "core_leave:weekly_rest_requires_24h_block": "يجب أن يغطي تعويض الراحة الأسبوعية كتلة 24 ساعة كاملة.",
  "core_leave:overtime_comp_minutes_required": "أدخلي عدد دقائق رصيد العمل الإضافي المطلوب استخدامه.",
  "core_leave:entitlement_minutes_mismatch": "مدة الاستحقاق الزمني لا تطابق الفترة المحددة.",
  "core_leave:entitlement_consumption_state_drift": "تغيرت حالة رصيد الاستحقاق الزمني. حدّثي البيانات ثم أعيدي المحاولة.",
  "core_leave:entitlement_consumption_concurrency_conflict": "تغير رصيد الاستحقاق الزمني أثناء التنفيذ. حدّثي البيانات ثم أعيدي المحاولة.",
  "core_leave:entitlement_ledger_missing": "تعذر العثور على قيد رصيد الاستحقاق الزمني المرتبط. راجعي الموارد البشرية.",
  "core_leave:entitlement_reversal_state_drift": "تغيرت حالة عكس رصيد الاستحقاق الزمني. راجعي السجل قبل إعادة المحاولة.",
  "core_leave:invalid_entitlement_ledger_minutes": "تعذر التحقق من مدة قيد الاستحقاق الزمني. راجعي الموارد البشرية.",
  "core_leave:entitlement_reversal_concurrency_conflict": "تغير رصيد الاستحقاق الزمني أثناء الإلغاء. حدّثي البيانات ثم أعيدي المحاولة.",
  "core_weekly_rest_work:not_weekly_rest_day": "هذا اليوم ليس راحة أسبوعية في الجدول.",
  "core_weekly_rest_work:approved_leave_conflict": "لا يمكن تنفيذ العملية لوجود إجازة معتمدة في نفس اليوم.",
  "core_weekly_rest_work:assignment_not_found": "لا يوجد تكليف عمل على يوم الراحة لإلغائه.",
  "core_client_connect:conversation_restricted": "تم إيقاف الإرسال مؤقتًا حتى تنتهي مراجعة الإدارة.",
  "core_client_connect:conversation_closed": "هذه المحادثة مغلقة.",
  "core_client_connect:disabled_for_client": "خدمة محادثات ملكات غير مفعلة لهذا الحساب.",
  "core_client_connect:conversation_forbidden": "لا تملك صلاحية الوصول إلى هذه المحادثة.",
  "core_cashback:insufficient_balance": "رصيد الكاش باك المتاح لا يكفي لهذه العملية.",
  "core_cashback:disabled": "الكاش باك غير مفعل حاليًا.",
  "core_client:phone_conflict": "رقم الجوال مرتبط بعميلة أخرى. استخدمي الملف الموجود أو رقمًا مختلفًا.",
  "core_client:invalid_phone": "رقم الجوال غير صحيح. أدخلي رقم جوال سعودي صحيح.",
  "core_client:identity_conflict": "بيانات العميلة تتعارض مع ملف موجود. راجعي الملف قبل المتابعة.",
  "core_leave:insufficient_balance": "رصيد الإجازة المتاح لا يكفي لتنفيذ هذه الإجازة.",
  "core_approval_authority:not_configured": "لم يتم تعيين الحساب المخوّل بالاعتماد النهائي للإجازات. راجع إدارة الحسابات.",
  "core_approval_authority:final_approver_required": "هذا الحساب يملك صلاحية المراجعة فقط. الاعتماد النهائي محصور بالمالك المُعيّن.",
  "core_approval_authority:self_approval_forbidden": "لا يمكن اعتماد إجازتك بنفسك، حتى لو كنت المعتمد النهائي.",
  "core_approval_authority:self_assignment_forbidden": "لا يمكن تعيين نفسك معتمدًا نهائيًا.",
  "core_approval_authority:delegation_requires_incumbent": "لا يمكن نقل صلاحية الاعتماد إلا بواسطة صاحبها الحالي.",
  "core_approval_authority:active_owner_required": "اختر حساب مالك نشطًا للاعتماد النهائي.",
  "core_approval_authority:concurrent_change": "تغيرت صلاحية الاعتماد أثناء التعديل. حدّث الصفحة وحاول مرة أخرى.",
  "core_permission:interval_conflict": "يوجد استئذان أو إجازة معتمدة تتداخل مع الوقت المحدد. اختر فترة أخرى أو راجع السجل الحالي.",
  "core_permission:cross_midnight_requires_review": "الاستئذان الذي يمتد بعد منتصف الليل يحتاج معالجة خاصة. اختر فترة ضمن اليوم نفسه.",
  "core_leave:hr_review_resolution_required": "نوع الإجازة يحتاج قرار موارد بشرية إضافيًا قبل الاعتماد.",
  "core_leave:statutory_validation_required": "نوع الإجازة يحتاج تحققًا نظاميًا إضافيًا قبل الاعتماد.",
  "core_leave:entitlement_consumption_runtime_required": "هذه الإجازة تعتمد على رصيد استحقاق زمني ولم يكتمل مسار خصم الاستحقاق.",
  "core_sick_leave:partial_day_requires_hr_review": "الإجازة المرضية الجزئية تتطلب مراجعة الموارد البشرية قبل اعتمادها.",
  "core_sick_leave:invalid_statutory_days": "عدد أيام الإجازة المرضية لا يطابق الضوابط النظامية.",
  "core_sick_leave:invalid_approval_state": "لا يمكن اعتماد الإجازة المرضية في حالتها الحالية. حدّث البيانات ثم حاول مجددًا.",
  "core_sick_leave:documentation_verification_required": "يجب التحقق من المستندات الطبية قبل اعتماد الإجازة المرضية.",
  "core_sick_leave:sick_year_state_segment_mismatch": "تعذر اعتماد الإجازة بسبب عدم تطابق سجل سنة الإجازات المرضية مع فتراتها. راجع الموارد البشرية.",
  "core_sick_leave:statutory_limit_review_required": "تتطلب هذه الإجازة المرضية مراجعة الموارد البشرية للتحقق من تطبيق الحد النظامي.",
  "core_sick_leave:approval_concurrency_conflict": "تغيرت بيانات اعتماد الإجازة المرضية أثناء العملية. حدّث البيانات ثم أعد المحاولة.",
  "core_sick_leave:segment_persistence_failed": "تعذر تسجيل فترات الإجازة المرضية. تحقق من حالة الطلب قبل إعادة المحاولة.",
  "core_sick_leave:approval_not_persisted": "لم يتم حفظ اعتماد الإجازة المرضية. تحقق من حالة الطلب قبل المحاولة مجددًا.",
  "core_sick_leave:invalid_cancellation_state": "لا يمكن إلغاء الإجازة المرضية في حالتها الحالية.",
  "core_sick_leave:active_segments_missing": "تعذر العثور على فترات الإجازة المرضية المرتبطة. راجع الموارد البشرية قبل الإلغاء.",
  "core_sick_leave:mixed_sick_year_segments": "تتوزع الإجازة على سجلات سنوات مرضية مختلفة ولا يمكن إلغاؤها بهذه العملية.",
  "core_sick_leave:later_usage_requires_rebuild": "توجد استخدامات مرضية لاحقة؛ يلزم إعادة بناء سجل الاستحقاق قبل الإلغاء.",
  "core_sick_leave:sick_year_state_missing": "سجل استحقاق الإجازة المرضية غير موجود. راجع الموارد البشرية.",
  "core_sick_leave:invalid_reversal_usage": "تعذر التحقق من أثر عكس الإجازة المرضية. راجع السجل قبل إعادة المحاولة.",
  "core_sick_leave:cancellation_concurrency_conflict": "تغير سجل الإجازة المرضية أثناء الإلغاء. حدّث البيانات ثم أعد المحاولة.",
  "core_special_leave:invalid_range": "نطاق تواريخ الإجازة الخاصة غير صالح.",
  "core_special_leave:evidence_reference_required": "أدخل مرجع المستند أو الإثبات المطلوب لهذه الإجازة الخاصة.",
  "core_special_leave:full_day_required": "يتطلب هذا النوع من الإجازة الخاصة أيامًا كاملة.",
  "core_special_leave:days_count_mismatch": "عدد الأيام لا يطابق نطاق تواريخ الإجازة.",
  "core_special_leave:must_start_on_event_date": "يجب أن تبدأ الإجازة في تاريخ الحدث المسجل.",
  "core_special_leave:active_employment_required": "يتطلب اعتماد الإجازة الخاصة وجود علاقة عمل نشطة.",
  "core_special_leave:hajj_requires_10_to_15_days": "يجب أن تتراوح إجازة الحج بين 10 و15 يومًا.",
  "core_special_leave:hajj_two_year_service_required": "يتطلب استحقاق إجازة الحج إكمال سنتين في الخدمة.",
  "core_special_leave:hajj_prior_performance_attestation_required": "يلزم تأكيد عدم أداء فريضة الحج سابقًا قبل اعتماد الإجازة.",
  "core_special_leave:hajj_once_per_service": "سبق تسجيل إجازة حج لهذه الموظفة خلال مدة خدمتها.",
  "core_special_leave:hajj_verified_eid_calendar_required": "تعذر التحقق من توافق الإجازة مع تقويم عيد الأضحى المعتمد.",
  "core_special_leave:exam_dates_required": "أدخل تواريخ الاختبارات المطلوبة لاعتماد الإجازة.",
  "core_special_leave:exam_requires_annual_or_unpaid_route": "يتطلب هذا الطلب مسار إجازة سنوية أو غير مدفوعة؛ لا يمكن اعتماده كإجازة اختبار مدفوعة.",
  "core_special_leave:repeated_exam_payroll_runtime_required": "لم يكتمل مسار معالجة الأثر المالي للاختبارات المعادة؛ راجع الموارد البشرية.",
  "core_special_leave:exam_actual_days_mismatch": "عدد تواريخ الاختبارات لا يطابق عدد أيام الإجازة.",
  "core_special_leave:exam_nonconsecutive_dates_require_separate_requests": "تواريخ الاختبارات غير متتابعة؛ قدّم طلبًا منفصلًا لكل فترة.",
  "core_special_leave:exam_range_mismatch": "تواريخ الاختبارات لا تطابق بداية ونهاية فترة الإجازة.",
  "core_special_leave:request_created_at_required": "تعذر التحقق من تاريخ تقديم الطلب. حدّث الطلب ثم أعد المحاولة.",
  "core_special_leave:exam_15_day_notice_required": "يجب تقديم طلب إجازة الاختبار قبل موعدها بخمسة عشر يومًا على الأقل.",
  "core_special_leave:marriage_max_5_days": "الحد الأقصى لإجازة الزواج خمسة أيام.",
  "core_special_leave:bereavement_max_5_days": "الحد الأقصى لإجازة الوفاة لهذه الفئة خمسة أيام.",
  "core_special_leave:sibling_bereavement_max_3_days": "الحد الأقصى لإجازة وفاة الأخ أو الأخت ثلاثة أيام.",
  "core_special_leave:newborn_max_3_days": "الحد الأقصى لإجازة المولود ثلاثة أيام.",
  "core_special_leave:newborn_must_be_within_7_days": "يجب أن تقع إجازة المولود خلال الأيام السبعة المحددة من تاريخ الولادة.",
  "core_special_leave:unsupported_type": "نوع الإجازة الخاصة غير مدعوم في مسار الاعتماد الحالي.",
  "core_special_leave:invalid_approval_state": "لا يمكن اعتماد الإجازة الخاصة في حالتها الحالية. حدّث البيانات ثم حاول مجددًا.",
  "core_special_leave:maternity_specialized_runtime_required": "لم يكتمل مسار التحقق المخصص لهذا النوع من الإجازة. راجع الموارد البشرية.",
  "core_special_leave:child_medical_care_specialized_runtime_required": "لم يكتمل مسار التحقق المخصص لهذا النوع من الإجازة. راجع الموارد البشرية.",
  "core_special_leave:widow_muslim_specialized_runtime_required": "لم يكتمل مسار التحقق المخصص لهذا النوع من الإجازة. راجع الموارد البشرية.",
  "core_special_leave:widow_non_muslim_specialized_runtime_required": "لم يكتمل مسار التحقق المخصص لهذا النوع من الإجازة. راجع الموارد البشرية.",
  "core_special_leave:approval_concurrency_conflict": "تغير سجل الإجازة الخاصة أثناء الاعتماد. حدّث البيانات ثم أعد المحاولة.",
  "core_special_leave:invalid_cancellation_state": "لا يمكن إلغاء الإجازة الخاصة في حالتها الحالية.",
  "core_special_leave:cancellation_concurrency_conflict": "تغير سجل الإجازة الخاصة أثناء الإلغاء. حدّث البيانات ثم أعد المحاولة.",
});

export function getCoreErrorMessage(code: unknown): string | undefined {
  if (typeof code !== "string" || !code) return undefined;

  return Object.prototype.hasOwnProperty.call(CORE_ERROR_MESSAGES, code)
    ? CORE_ERROR_MESSAGES[code]
    : undefined;
}

export function coreErrorMessageOrFallback(code: unknown, fallback: string): string {
  return getCoreErrorMessage(code) || fallback;
}

export function safeUnknownErrorMessage(message: unknown, fallback: string): string {
  void message;
  return fallback;
}

export function localizedCoreApiMessage(
  status: number,
  code: unknown,
  fallback: string
): string {
  void fallback;
  const specific = getCoreErrorMessage(code);
  if (specific) return specific;
  if (status === 401) return "انتهت جلسة الدخول. سجّل الدخول مرة أخرى.";
  if (status === 403) return "ليست لديك صلاحية لتنفيذ هذه العملية.";

  if (status === 409) {
    return typeof code === "string" && code.includes("slot")
      ? "الموعد محجوز بالفعل. اختاري وقتًا آخر."
      : "تعذر تنفيذ الإجراء بسبب تعارض في البيانات. راجع حالة العنصر وحدّثه ثم أعد المحاولة.";
  }
  if (status === 400 || status === 422) return "تعذر تنفيذ الإجراء لأن بعض البيانات غير صحيحة أو ناقصة. راجع الحقول المطلوبة.";
  if (status === 408) return "انتهت مهلة الاتصال بالخدمة الأساسية.";
  if (status >= 500) return "الخدمة الأساسية غير متاحة مؤقتًا.";
  return "تعذر تنفيذ الطلب لسبب غير محدد من الخدمة الأساسية.";
}

export function payrollActionErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === "string") {
    return getCoreErrorMessage(error) || fallback;
  }
  if (!error || typeof error !== "object") return fallback;
  try {
    const ownValue = (key: string): unknown => {
      const descriptor = Object.getOwnPropertyDescriptor(error, key);
      return descriptor && Object.prototype.hasOwnProperty.call(descriptor, "value")
        ? descriptor.value
        : undefined;
    };
    const code = ownValue("code");
    const status = ownValue("status");
    const specific = getCoreErrorMessage(code);
    if (specific) return specific;
    if (typeof status === "number" && Number.isInteger(status) && (status === 0 || (status >= 100 && status <= 599))) {
      return localizedCoreApiMessage(status, code, "");
    }
    if (code === undefined) {
      return getCoreErrorMessage(ownValue("message")) || fallback;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function knownPayrollErrorCode(error: unknown): string {
  if (typeof error === "string") return getCoreErrorMessage(error) ? error : "";
  if (!error || typeof error !== "object") return "";
  try {
    const code = Object.getOwnPropertyDescriptor(error, "code");
    if (code) {
      if (!Object.prototype.hasOwnProperty.call(code, "value")) return "";
      return typeof code.value === "string" && getCoreErrorMessage(code.value) ? code.value : "";
    }
    const message = Object.getOwnPropertyDescriptor(error, "message");
    if (!message || !Object.prototype.hasOwnProperty.call(message, "value")) return "";
    return typeof message.value === "string" && getCoreErrorMessage(message.value) ? message.value : "";
  } catch {
    return "";
  }
}
