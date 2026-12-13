import DashboardNumberInputV2 from "../../components/dashboard-v2/DashboardNumberInputV2";
import { DashboardTimeInputV2 } from "../../components/dashboard-v2/DashboardNativeControlBridgeV2";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DashboardDatePickerV2,
  DashboardFieldV2,
  DashboardSelectV2,
} from "../../components/dashboard-v2";
import {
  WorkspaceCardV2,
  WorkspaceHelpButtonV2,
  WorkspaceHelpDrawerV2,
  WorkspaceMetricV2,
  WorkspaceNoticeV2,
  WorkspaceStatusBadgeV2,
  type WorkspaceHelpTopicV2,
  WorkspaceSwitchV2,
  WorkspaceTableV2,
  WorkspaceTabHeaderV2,
} from "../../components/dashboard-v2/employee-workspace/EmployeeWorkspacePrimitivesV2";
import { CoreHrService } from "../../services/CoreHrService";
import { isCanonicalEmployeeIdentityId } from "../../helpers/employeeIdentityId";
import {
  SCHEDULE_EXCEPTION_CHANGED_EVENT,
  buildScheduleExceptionRestorePayload,
  filterScheduleExceptionsForView,
  getScheduleExceptionAction,
  getScheduleExceptionRestoreConfirmationMessage,
  isCancelledScheduleException,
  type ScheduleExceptionFilter,
} from "./shiftExceptionRestore";
import { useEmployeeLanguage } from "./employeeLanguage";
import type {
  CoreResolvedShift,
  CoreScheduleException,
  CoreShiftAssignment,
  CoreShiftChangePreview,
  CoreShiftTemplate,
} from "../../types/hrCoreApi";

export const SHIFT_TEMPLATES_CHANGED_EVENT = "malikat:shift-templates-changed";

const SHIFT_CONTROL_HELP_TOPICS = {
  overview: {
    title: "قوالب الشفتات والاستثناءات",
    description: "إنشاء مصدر وقت الدوام وسياساته، ثم معالجة الحالات المؤقتة دون كسر الجدول الأساسي.",
    purpose: "قالب الشفت هو التعريف المركزي ليوم العمل: اسمه، وقت بدايته ونهايته، فترة سماح التأخير، وإمكانية إغلاق بصمة الحضور بعد مدة محددة. بعد إنشاء القالب يتم توزيعه على الموظفات وأيام الأسبوع. أما الاستثناء فيتقدم على الجدول لفترة قصيرة فقط، ثم يعود النظام تلقائيًا إلى الجدول الأساسي.",
    useWhen: "تريد إنشاء شفت صباحي أو مسائي يُستخدم أكثر من مرة، تعديل سياسة حضور مشتركة، أو تسجيل تغيير مؤقت مثل رمضان أو تدريب.",
    notFor: "تغيير يوم راحة أسبوعية ثابت أو تسجيل إجازة سنوية/مرضية؛ يوم الراحة من الأسبوع التشغيلي والإجازة من رصيد الإجازات.",
    example: {
      title: "شفت مسائي مع دوام رمضان",
      situation: "الدوام العادي 3:00 م إلى 11:00 م، سماح التأخير 15 دقيقة، وإغلاق بصمة الحضور بعد 30 دقيقة. في رمضان فقط يصبح الدوام 2:00 م إلى 10:00 م.",
      action: "أنشئ قالب «المسائي» بالسياسات العادية ووزعه على أيام الموظفة. لرمضان أنشئ استثناءً للفترة المطلوبة بساعات 2:00 م إلى 10:00 م بدل تعديل القالب العام.",
      result: "تستخدم جميع الأيام العادية القالب المسائي، وتستخدم أيام رمضان وقت الاستثناء فقط، ثم يعود الدوام تلقائيًا إلى 3:00 م بعد انتهاء الفترة.",
    },
    steps: [
      { title: "أنشئ القالب", description: "حدد اسم الشفت ووقته وسياسة التأخير وإغلاق بصمة الحضور." },
      { title: "وزّعه على الجدول", description: "ارجع للأسبوع التشغيلي واختر القالب لأيام عمل الموظفة." },
      { title: "استخدم الاستثناء عند الحاجة", description: "لراحة يوم أو شفت بديل أو وقت مؤقت استخدم الاستثناء بدل تعديل القالب العام." },
      { title: "راجع الشفت المطبق", description: "اختر تاريخًا وتأكد من المصدر والوقت النهائي قبل الاعتماد." },
    ],
    important: "تعديل قالب مستخدم ينعكس على كل الموظفات والأيام المرتبطة به؛ لا تعدله لمعالجة حالة تخص موظفة أو يومًا واحدًا.",
  },
  appliedShift: {
    title: "الشفت المطبق الآن",
    description: "معاينة النتيجة النهائية التي سيستخدمها الحضور والراتب في تاريخ محدد.",
    purpose: "يجمع هذا القسم جميع المصادر ويعرض القرار النهائي لليوم: يبدأ بالاستثناء إن وجد، ثم جدول الأسبوع، ثم التعيين الاحتياطي للبيانات القديمة. يوضح أيضًا وقت البداية والنهاية وسياسة التأخير وإغلاق البصمة، حتى تعرف بالضبط لماذا ظهر اليوم بهذا الشكل.",
    useWhen: "تلاحظ أن يومًا ظهر بوقت غير متوقع، تريد التأكد من أولوية استثناء، أو تراجع سبب احتساب تأخير أو غياب.",
    notFor: "إجراء التعديل نفسه؛ هذه شاشة تحقق ومعاينة، والتعديل يتم من القالب أو الأسبوع التشغيلي أو الاستثناء.",
    example: {
      title: "استثناء يتقدم على الجدول",
      situation: "الثلاثاء في الجدول الأسبوعي مرتبط بالشفت المسائي 3:00 م إلى 11:00 م، لكن يوجد استثناء تدريب في نفس التاريخ من 10:00 ص إلى 2:00 م.",
      action: "اختر تاريخ الثلاثاء في «الشفت المطبق الآن» وراجع خانة المصدر والوقت.",
      result: "سيظهر المصدر «استثناء» والوقت 10:00 ص إلى 2:00 م؛ لأن الاستثناء أعلى أولوية. بعد انتهاء الاستثناء يعود الثلاثاء إلى الشفت المسائي.",
    },
    steps: [
      { title: "اختر التاريخ", description: "حدد اليوم الذي تريد معرفة شفته الفعلي." },
      { title: "راجع المصدر", description: "تحقق هل النتيجة جاءت من استثناء، جدول أسبوعي، أو تعيين احتياطي." },
      { title: "راجع السياسة", description: "تأكد من وقت الدوام ومرونة الحضور ووقت إغلاق بصمة الحضور." },
      { title: "صحح المصدر", description: "عند وجود خطأ عدّل المصدر الذي ظهر في المعاينة بدل تغيير سجل الحضور يدويًا." },
    ],
    important: "المعاينة لا تحفظ أي تغيير؛ هدفها تفسير النتيجة النهائية قبل تعديل المصدر الصحيح.",
  },
  fallbackAssignment: {
    title: "تعيين الشفت الاحتياطي",
    description: "مسار توافق للموظفات القديمة التي لا يوجد لها أسبوع تشغيلي مكتمل.",
    purpose: "يحفظ شفتًا افتراضيًا على مستوى الموظفة ويستخدمه فقط عندما لا يجد النظام استثناءً ولا جدولًا أسبوعيًا صالحًا لذلك اليوم. وجوده يمنع ضياع وقت الدوام للبيانات القديمة أثناء الانتقال إلى النظام الجديد، لكنه ليس المسار المفضل للموظفات الجديدة.",
    useWhen: "لديك موظفة قديمة ما زالت بياناتها تعتمد على تعيين شفت عام، أو تحتاج فترة انتقالية قبل استكمال أسبوعها التشغيلي.",
    notFor: "إنشاء جدول موظفة جديدة أو توزيع أيام الراحة؛ استخدم الأسبوع التشغيلي لأنه أوضح وأدق.",
    example: {
      title: "موظفة قديمة بلا جدول أسبوعي",
      situation: "ملف موظفة قديم يحتوي حضورًا ورواتب، لكنه لا يحتوي توزيع شفتات لكل يوم.",
      action: "اختر قالب «المسائي»، حدد بداية التطبيق كتعيين دائم، افحص التداخلات ثم احفظ. بعد إنشاء الأسبوع التشغيلي سيصبح هو المصدر الأعلى.",
      result: "يستطيع النظام حل وقت الدوام للأيام التي لا يوجد لها جدول، دون أن يمنع الانتقال لاحقًا إلى الأسبوع التشغيلي.",
    },
    steps: [
      { title: "اختر القالب", description: "حدد شفتًا جاهزًا يناسب بيانات الموظفة القديمة." },
      { title: "حدد المدة", description: "اختر دائمًا أو مؤقتًا وحدد بداية ونهاية التطبيق بدقة." },
      { title: "افحص التداخل", description: "راجع أي تعيين سابق أو فترة رواتب مقفلة قبل الحفظ." },
      { title: "خطط للانتقال", description: "أنشئ الأسبوع التشغيلي عند توفر البيانات ثم أوقف الاعتماد على التعيين الاحتياطي." },
    ],
    important: "الاستثناء وجدول الأسبوع يتقدمان على هذا التعيين. لا تعتبره بديلًا دائمًا عن توزيع الشفتات الأسبوعي.",
  },
  employeeAssignments: {
    title: "تعيينات الموظفة",
    description: "عرض سجل تعيينات الشفت الاحتياطية الحالية والقادمة والمنتهية.",
    purpose: "يوضح هذا السجل أي قالب احتياطي عُيّن للموظفة، متى بدأ، متى ينتهي، وما حالته. يفيد في اكتشاف التداخلات، مراجعة سبب استخدام شفت قديم، وإنهاء تعيين لم يعد مطلوبًا دون تعديل قالب الشفت نفسه.",
    useWhen: "تراجع موظفة قديمة، تريد معرفة لماذا استُخدم شفت احتياطي، أو تحتاج إنهاء/تعديل تعيين مؤقت.",
    notFor: "عرض توزيع الشفت اليومي؛ ذلك موجود في الأسبوع التشغيلي، وهذه القائمة تخص التعيينات الاحتياطية فقط.",
    example: {
      title: "تعيين مؤقت ثم عودة للتعيين الدائم",
      situation: "للموظفة تعيين دائم مسائي، وتم تعيين شفت صباحي مؤقت من 1 إلى 15 أغسطس.",
      action: "راجع القائمة للتأكد من أن المؤقت له تاريخ نهاية صحيح ولا يتداخل مع تعيين آخر غير مقصود.",
      result: "يُستخدم الصباحي خلال الفترة المحددة، ثم يعود التعيين الدائم بعد 15 أغسطس إذا لم يوجد أسبوع تشغيلي أو استثناء أعلى أولوية.",
    },
    steps: [
      { title: "راجع الحالة", description: "نشط يعني مطبق الآن، مجدول يعني سيبدأ لاحقًا، ومنتهٍ يعني انتهت فترته." },
      { title: "راجع المدة", description: "تأكد من البداية والنهاية وعدم وجود فجوة أو تداخل غير مقصود." },
      { title: "عدّل أو أنهِ", description: "غيّر التعيين نفسه ولا تعدّل القالب العام إذا كانت المشكلة تخص موظفة واحدة." },
    ],
    important: "وجود تعيين هنا لا يلغي أولوية الاستثناء أو جدول الأسبوع، لذلك راجع «الشفت المطبق الآن» لمعرفة النتيجة النهائية.",
  },
  shiftTemplate: {
    title: "إنشاء قالب شفت",
    description: "تعريف وقت يوم العمل وسياسة الحضور مرة واحدة لإعادة استخدامها.",
    purpose: "القالب يجمع كل القواعد المشتركة ليوم العمل في سجل واحد: الاسم، رمز الشفت، وقت البداية والنهاية، مدة الاستراحة، فترة سماح التأخير، وإغلاق بصمة الحضور. عندما تختاره في أي يوم لا يعيد المستخدم كتابة هذه الإعدادات، ويضمن النظام أن الحضور والراتب يستخدمان نفس السياسة.",
    useWhen: "لديك نمط دوام متكرر مثل صباحي، مسائي، أو شفت رمضان سيُستخدم مع أكثر من موظفة أو أكثر من يوم.",
    notFor: "تغيير ساعات موظفة ليوم واحد أو فترة قصيرة؛ أنشئ استثناءً بدل إنشاء/تعديل قالب عام.",
    example: {
      title: "قالب الشفت المسائي",
      situation: "العمل من 3:00 م إلى 11:00 م، فترة سماح التأخير 15 دقيقة، وإغلاق بصمة الحضور بعد 30 دقيقة.",
      action: "أنشئ قالبًا باسم «الشفت المسائي»، أدخل الوقت، اجعل السماح 15، فعّل إغلاق الحضور وأدخل 30. بعد ذلك وزعه على أيام العمل.",
      result: "إذا حضرت الموظفة 3:11 وخرجت 11:11 فلا يبقى تأخير غير معوض. إذا خرجت 11:05 يبقى 6 دقائق تأخير. بعد 3:30 تُغلق بصمة الحضور إذا كان الإغلاق مفعلًا، مع بقاء الإدارة قادرة على التصحيح.",
    },
    steps: [
      { title: "سمّ الشفت", description: "استخدم اسمًا واضحًا مثل الصباحي 8-4 أو المسائي 3-11." },
      { title: "حدد الوقت", description: "أدخل بداية ونهاية الدوام الفعليتين، بما في ذلك الشفت الذي يتجاوز منتصف الليل إن كان مدعومًا." },
      { title: "حدد المرونة", description: "فترة سماح التأخير تسمح بالدخول خلال النافذة، لكنها لا تلغي الدقائق غير المعوضة عند نهاية الدوام." },
      { title: "حدد إغلاق البصمة", description: "فعّل الإغلاق وحدد المدة التي بعدها لا تقبل بصمة حضور الموظفة." },
      { title: "راجع قبل التوزيع", description: "تأكد أن مدة الإغلاق ليست أقل من فترة السماح وأن القالب نشط." },
    ],
    important: "لا يوجد سماح خروج مبكر. الخروج قبل وقت نهاية الشفت يُحسب نقصًا من أول دقيقة، والتأخير لا يُعفى إلا بمقدار ما عُوّض بعد نهاية الشفت.",
  },
  shiftException: {
    title: "استثناء الشفت",
    description: "تغيير مؤقت ليوم أو فترة دون تعديل القالب أو الجدول الأساسي.",
    purpose: "الاستثناء يضع قاعدة مؤقتة أعلى من الأسبوع التشغيلي خلال تواريخ محددة. يمكن أن يجعل الفترة راحة/إغلاقًا معتمدًا، يبدلها إلى قالب شفت آخر، أو يحدد وقتًا مخصصًا. عند انتهاء الفترة يختفي أثره تلقائيًا ويعود النظام إلى الجدول الأصلي.",
    useWhen: "دوام رمضان، تدريب، مناسبة، تبديل شفت مؤقت، إغلاق فرع، أو تغيير ساعات ليوم/فترة محددة.",
    notFor: "راحة أسبوعية تتكرر دائمًا أو إجازة تخص رصيد الموظفة؛ استخدم الأسبوع التشغيلي أو نظام الإجازات.",
    example: {
      title: "تدريب يوم واحد",
      situation: "الموظفة شفتها المعتاد 3:00 م إلى 11:00 م، لكن يوم 12 أغسطس لديها تدريب من 10:00 ص إلى 2:00 م.",
      action: "أنشئ استثناءً ليوم 12 أغسطس بنوع وقت مخصص، وأدخل 10:00 ص إلى 2:00 م مع ملاحظة «تدريب».",
      result: "يحسب الحضور ذلك اليوم على وقت التدريب فقط، وفي يوم 13 أغسطس يعود النظام تلقائيًا إلى الشفت المسائي المعتاد.",
    },
    steps: [
      { title: "اختر النوع", description: "حدد راحة/إغلاق، شفت بديل، أو وقتًا مخصصًا." },
      { title: "حدد الفترة", description: "اختر تاريخ البداية والنهاية؛ اجعلهما متطابقين لاستثناء يوم واحد." },
      { title: "أدخل المصدر الصحيح", description: "اختر القالب البديل أو الساعات المخصصة حسب نوع الاستثناء." },
      { title: "افحص الاستثناء", description: "راجع أثره والمصدر النهائي قبل الحفظ." },
    ],
    important: "الاستثناء أعلى أولوية من جدول الأسبوع خلال مدته. استخدم ملاحظة واضحة لأن أثره يصل إلى الحضور والراتب.",
  },
  templatesList: {
    title: "قائمة قوالب الشفتات",
    description: "مراجعة القوالب العامة المحفوظة والسياسات المرتبطة بكل قالب.",
    purpose: "تعرض القائمة جميع القوالب التي يمكن توزيعها على الموظفات، مع وقت كل قالب، فترة السماح، إعداد إغلاق البصمة، وحالته. من هنا تعرف أي قالب مستخدم قبل فتحه للتعديل، وتمنع إنشاء قوالب مكررة بأسماء مختلفة لنفس الوقت.",
    useWhen: "تريد مراجعة القوالب المتاحة، تعديل سياسة عامة، تعطيل قالب قديم، أو اختيار القالب الصحيح قبل توزيعه.",
    notFor: "تغيير يوم موظفة بعينها؛ تعديل القالب ينعكس على كل استخداماته وليس على موظفة واحدة فقط.",
    example: {
      title: "تعديل سماح قالب مستخدم",
      situation: "قالب «المسائي» مستخدم لدى خمس موظفات، وفترة السماح الحالية 15 دقيقة.",
      action: "قبل تغييرها إلى 20 دقيقة، راجع أن القرار مقصود لكل الموظفات والأيام المرتبطة بالقالب، ثم افتح القالب وعدله.",
      result: "من تاريخ اعتماد التعديل ستستخدم جميع الأيام المرتبطة بالقالب السياسة الجديدة؛ لذلك لا تستخدم هذا الإجراء لمعالجة حالة فردية.",
    },
    steps: [
      { title: "راجع الاسم والوقت", description: "تأكد أن القالب ليس نسخة مكررة من قالب قائم." },
      { title: "راجع السياسة", description: "افحص فترة السماح وإغلاق البصمة قبل التعديل." },
      { title: "عدّل بحذر", description: "تذكر أن التعديل يؤثر في كل الموظفات والأيام التي تستخدم القالب." },
      { title: "عطّل بدل الحذف", description: "عند إيقاف استخدام قالب قديم عطّله مع الحفاظ على السجل التاريخي." },
    ],
    important: "لا تحذف أو تغيّر قالبًا مستخدمًا في فترات رواتب مقفلة دون مراجعة الأثر التاريخي.",
  },
  exceptionsList: {
    title: "استثناءات الموظفة",
    description: "مراجعة التغييرات المؤقتة المسجلة وتواريخها ومصادرها.",
    purpose: "تعرض هذه القائمة كل استثناء مسجل للموظفة، سواء كان إغلاقًا، شفتًا بديلًا، أو وقتًا مخصصًا. تساعدك على اكتشاف استثناء قديم ما زال يغطي تاريخًا غير مقصود، ومعرفة لماذا لم يستخدم النظام جدول الأسبوع في يوم معين.",
    useWhen: "تراجع سبب ظهور يوم كشفت مختلف، تريد إلغاء استثناء انتهت الحاجة إليه، أو تتحقق من عدم وجود فترات متداخلة.",
    notFor: "إدارة الراحة الأسبوعية أو قوالب الشفتات العامة؛ هذه القائمة تخص الاستثناءات المؤقتة للموظفة فقط.",
    example: {
      title: "استثناء خاطئ يغطي يومين",
      situation: "تم تسجيل تدريب ليوم 5 أغسطس، لكن تاريخ النهاية وُضع 6 أغسطس بالخطأ.",
      action: "افتح الاستثناء من القائمة وعدّل النهاية إلى 5 أغسطس، أو ألغِه ثم أنشئ السجل الصحيح.",
      result: "يوم 5 يستخدم وقت التدريب، ويوم 6 يعود إلى جدول الأسبوع بدل الاستمرار على الاستثناء الخاطئ.",
    },
    steps: [
      { title: "راجع الفترة", description: "تأكد من تاريخ البداية والنهاية وعدم تغطية أيام إضافية." },
      { title: "راجع النوع والوقت", description: "تأكد أن الإغلاق أو الشفت البديل أو الوقت المخصص هو المقصود." },
      { title: "عدّل أو ألغِ", description: "عند الإلغاء يعود النظام إلى المصدر التالي: جدول الأسبوع ثم التعيين الاحتياطي." },
    ],
    important: "الراحة الأسبوعية الثابتة لا تظهر هنا؛ تُدار من الأسبوع التشغيلي. والإجازات الفعلية تُدار من نظام الإجازات.",
  },
} satisfies Record<string, WorkspaceHelpTopicV2>;

type ShiftControlSectionProps = {
  isVisible: boolean;
  employeeId: string;
  templatesOnly?: boolean;
  employeeUid?: string;
  employeeIds?: string[];
  employeeName?: string;
  canManage: boolean;
};

type TemplateForm = {
  id: string;
  name: string;
  code: string;
  startTime: string;
  endTime: string;
  breakMinutes: string;
  lateGraceMinutes: string;
  attendanceLockEnabled: boolean;
  attendanceLockAfterMinutes: string;
  overtimeAfterMinutes: string;
  active: boolean;
};

type AssignmentForm = {
  id: string;
  shiftTemplateId: string;
  effectiveFrom: string;
  effectiveTo: string;
  assignmentType: "permanent" | "temporary";
  reason: string;
};

type ExceptionForm = {
  dateFrom: string;
  dateTo: string;
  exceptionType: "shift" | "off" | "custom";
  shiftTemplateId: string;
  startTime: string;
  endTime: string;
  note: string;
};

function todayKey() {
  const date = new Date();
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function boolish(value: unknown) {
  return value === true || value === 1 || value === "1" || value === "true";
}

function cleanText(value: unknown) {
  return String(value || "").trim();
}

function uniqueCleanTexts(values: unknown[]) {
  return Array.from(new Set(values.map(cleanText).filter(Boolean)));
}

const isCoreEmployeeIdentifier = isCanonicalEmployeeIdentityId;


function parseSnapshot(value: unknown) {
  const raw = cleanText(value);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function templateForAssignment(assignment: CoreShiftAssignment | null | undefined, templates: CoreShiftTemplate[]) {
  const templateId = cleanText(assignment?.shiftTemplateId || (assignment as Record<string, unknown> | null | undefined)?.shift_template_id);
  return templates.find((template) => template.id === templateId) || null;
}

function assignmentShiftName(assignment: CoreShiftAssignment | null | undefined, templates: CoreShiftTemplate[]) {
  const template = templateForAssignment(assignment, templates);
  const snapshot = parseSnapshot(assignment?.snapshotJson || (assignment as Record<string, unknown> | null | undefined)?.snapshot_json);
  return cleanText(assignment?.shiftName || (assignment as Record<string, unknown> | null | undefined)?.shift_name || template?.name || snapshot.name || snapshot.shiftName || snapshot.shift_name);
}

function assignmentShiftRecord(assignment: CoreShiftAssignment | null | undefined, templates: CoreShiftTemplate[]) {
  const template = templateForAssignment(assignment, templates);
  const snapshot = parseSnapshot(assignment?.snapshotJson || (assignment as Record<string, unknown> | null | undefined)?.snapshot_json);
  return { ...(snapshot || {}), ...(template || {}), ...(assignment || {}) } as Record<string, unknown>;
}

function isAssignmentActiveOnDate(assignment: CoreShiftAssignment, dateKey: string) {
  const status = cleanText(assignment.status);
  const fromDate = cleanText(assignment.effectiveFrom || (assignment as Record<string, unknown>).effective_from);
  const toDate = cleanText(assignment.effectiveTo || (assignment as Record<string, unknown>).effective_to);
  if (status === "cancelled") return false;
  if (!fromDate) return false;
  return fromDate <= dateKey && (!toDate || toDate >= dateKey);
}

function resolvedShiftRank(row?: CoreResolvedShift | null) {
  const source = cleanText(row?.source).toLowerCase();
  const exceptionType = cleanText(row?.exceptionType || row?.exception_type).toLowerCase();
  if (source === "exception" && exceptionType === "off") return 6;
  if (source === "weekly_rest_work_assignment") return 5;
  if (source === "exception") return 4;
  if (source === "weekly_schedule") return 3;
  if (source === "assignment") return 2;
  if (source && source !== "none") return 1;
  return 0;
}

function pickBestResolvedShift(rows: Array<CoreResolvedShift | null | undefined>) {
  return rows
    .filter(Boolean)
    .sort((left, right) => resolvedShiftRank(right) - resolvedShiftRank(left))[0] || null;
}


function numberInput(value: unknown, fallback = "0") {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? String(number) : fallback;
}

function readNumber(value: unknown) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number : 0;
}

function validTime(value: string) {
  const match = /^(\d{2}):(\d{2})$/.exec(cleanText(value));
  if (!match) return false;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59;
}

function timeMinutes(value: string) {
  if (!validTime(value)) return null;
  const [hour, minute] = value.split(":").map(Number);
  return hour * 60 + minute;
}

function crossesMidnight(startTime: string, endTime: string) {
  const start = timeMinutes(startTime);
  const end = timeMinutes(endTime);
  return start !== null && end !== null && end < start;
}

function shiftPreviewDescription(
  preview: CoreShiftChangePreview,
  language: "ar" | "en" = "ar"
) {
  const affectedDays = readNumber(preview.affectedDays ?? preview.affected_days);
  const overlappingAssignments = readNumber(preview.overlappingAssignmentsCount ?? preview.overlapping_assignments_count);
  const overlappingExceptions = readNumber(preview.overlappingExceptionsCount ?? preview.overlapping_exceptions_count);
  const lockedPeriods = readNumber(preview.lockedPeriodsCount ?? preview.locked_periods_count);
  const changeType = cleanText(preview.changeType ?? preview.change_type);

  if (language === "en") {
    const affectedText = affectedDays === 1
      ? "Only one attendance day will be affected."
      : affectedDays > 1
        ? `${affectedDays} attendance days will be affected.`
        : "No existing attendance days will change based on this check.";

    const assignmentText = changeType === "exception"
      ? overlappingAssignments
        ? `${overlappingAssignments} shift assignment(s) overlap this period; they remain stored, but the exception takes priority while active.`
        : "No shift assignment overlaps this period."
      : overlappingAssignments
        ? `${overlappingAssignments} shift assignment(s) overlap this period; Core will resolve the overlap when the new assignment is saved.`
        : "No overlapping shift assignments were found.";

    const exceptionText = overlappingExceptions
      ? changeType === "exception"
        ? `${overlappingExceptions} active exception(s) overlap this period; cancel the overlap or change the dates before saving.`
        : `${overlappingExceptions} active exception(s) overlap this period and will remain higher priority than the fallback assignment.`
      : "No overlapping active exceptions were found.";

    const lockedText = lockedPeriods
      ? `Warning: ${lockedPeriods} locked payroll period(s) are affected. Enable post-lock adjustment recording before saving.`
      : "No locked payroll periods are affected by this change.";

    return `${affectedText} ${assignmentText} ${exceptionText} ${lockedText}`;
  }

  const affectedText = affectedDays === 1
    ? "سيتم تعديل يوم واحد فقط."
    : affectedDays > 1
      ? `سيتم تعديل ${affectedDays} أيام.`
      : "لن تتغير أيام حضور حالية حسب الفحص.";

  const assignmentText = changeType === "exception"
    ? overlappingAssignments
      ? `يوجد ${overlappingAssignments} تعيين شفت في نفس الفترة؛ سيبقى محفوظًا لكن الاستثناء يتقدم عليه أثناء مدته.`
      : "لا يوجد تعيين شفت متداخل في هذه الفترة."
    : overlappingAssignments
      ? `يوجد ${overlappingAssignments} تعيين شفت متداخل وسيعالج Core التداخل عند حفظ التعيين الجديد.`
      : "لا توجد تعيينات شفت متداخلة.";

  const exceptionText = overlappingExceptions
    ? changeType === "exception"
      ? `يوجد ${overlappingExceptions} استثناء نشط متداخل؛ يجب إلغاؤه أو تعديل الفترة قبل الحفظ.`
      : `يوجد ${overlappingExceptions} استثناء نشط في نفس الفترة، وسيظل أعلى أولوية من التعيين الاحتياطي.`
    : "لا توجد استثناءات نشطة متداخلة.";

  const lockedText = lockedPeriods
    ? `تنبيه: يوجد ${lockedPeriods} فترة رواتب مقفلة. يتطلب الحفظ تفعيل تسجيل تسوية بعد الإقفال.`
    : "لا توجد فترات رواتب مقفلة ضمن نطاق التغيير.";

  return `${affectedText} ${assignmentText} ${exceptionText} ${lockedText}`;
}

function formatWindow(
  row?: Partial<CoreShiftTemplate | CoreShiftAssignment | CoreScheduleException | CoreResolvedShift> | null,
  language: "ar" | "en" = "ar"
) {
  const record = row as Record<string, unknown> | null | undefined;
  const start = cleanText(record?.templateStartTime || record?.template_start_time || record?.startTime || record?.start_time);
  const end = cleanText(record?.templateEndTime || record?.template_end_time || record?.endTime || record?.end_time);
  if (!start && !end) return language === "en" ? "No time" : "بدون وقت";
  const to12Hour = (value: string) => {
    const match = /^(\\d{1,2}):(\\d{2})/.exec(value);
    if (!match) return value || "--:--";
    const hour24 = Number(match[1]);
    const minute = Number(match[2]);
    if (!Number.isFinite(hour24) || hour24 < 0 || hour24 > 23 || minute < 0 || minute > 59) {
      return value || "--:--";
    }
    const hour12 = hour24 % 12 || 12;
    const suffix = language === "en" ? (hour24 >= 12 ? "PM" : "AM") : (hour24 >= 12 ? "م" : "ص");
    return `${hour12}:${String(minute).padStart(2, "0")} ${suffix}`;
  };
  return `${to12Hour(start)} - ${to12Hour(end)}`;
}

function statusLabel(value: unknown) {
  const status = cleanText(value);
  if (status === "published") return "منشور";
  if (status === "draft") return "مسودة";
  if (status === "cancelled") return "ملغي";
  if (status === "approved") return "معتمد";
  if (status === "active") return "نشط";
  return status || "غير محدد";
}

function assignmentStatus(assignment: CoreShiftAssignment) {
  const today = todayKey();
  const status = cleanText(assignment.status);
  if (status === "cancelled") return "ملغي";
  if (assignment.effectiveTo && assignment.effectiveTo < today) return "منتهي";
  if (assignment.effectiveFrom > today) return "مجدول";
  if (status === "published") return "نشط";
  return statusLabel(status);
}

function assignmentTone(assignment: CoreShiftAssignment): "success" | "gold" | "danger" | "default" {
  const label = assignmentStatus(assignment);
  if (label === "نشط") return "success";
  if (label === "مجدول") return "gold";
  if (label === "ملغي") return "danger";
  return "default";
}

function exceptionTypeLabel(type: string) {
  if (type === "shift") return "شفت بديل";
  if (type === "off") return "راحة";
  if (type === "custom") return "وقت مخصص";
  return type || "استثناء";
}

function emptyTemplateForm(): TemplateForm {
  return {
    id: "",
    name: "",
    code: "",
    startTime: "10:00",
    endTime: "18:00",
    breakMinutes: "0",
    lateGraceMinutes: "15",
    attendanceLockEnabled: false,
    attendanceLockAfterMinutes: "30",
    overtimeAfterMinutes: "0",
    active: true,
  };
}

function emptyAssignmentForm(): AssignmentForm {
  return {
    id: "",
    shiftTemplateId: "",
    effectiveFrom: todayKey(),
    effectiveTo: "",
    assignmentType: "permanent",
    reason: "تعيين شفت من إدارة الموظفات",
  };
}

function emptyExceptionForm(): ExceptionForm {
  const today = todayKey();
  return {
    dateFrom: today,
    dateTo: today,
    exceptionType: "shift",
    shiftTemplateId: "",
    startTime: "10:00",
    endTime: "18:00",
    note: "استثناء من إدارة الموظفات",
  };
}

export default function ShiftControlSection({
  isVisible,
  employeeId,
  templatesOnly = false,
  employeeUid = "",
  employeeIds = [],
  employeeName,
  canManage,
}: ShiftControlSectionProps) {
  const { language, t, tr } = useEmployeeLanguage();
  const [templates, setTemplates] = useState<CoreShiftTemplate[]>([]);
  const [assignments, setAssignments] = useState<CoreShiftAssignment[]>([]);
  const [exceptions, setExceptions] = useState<CoreScheduleException[]>([]);
  const [resolvedDate, setResolvedDate] = useState(todayKey());
  const [resolvedShift, setResolvedShift] = useState<CoreResolvedShift | null>(null);
  const [preview, setPreview] = useState<CoreShiftChangePreview | null>(null);
  const [previewKind, setPreviewKind] = useState<"assignment" | "exception" | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [allowLockedPeriodAdjustment, setAllowLockedPeriodAdjustment] = useState(false);
  const [templateForm, setTemplateForm] = useState<TemplateForm>(() => emptyTemplateForm());
  const [assignmentForm, setAssignmentForm] = useState<AssignmentForm>(() => emptyAssignmentForm());
  const [exceptionForm, setExceptionForm] = useState<ExceptionForm>(() => emptyExceptionForm());
  const [exceptionFilter, setExceptionFilter] = useState<ScheduleExceptionFilter>("current");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [helpTopic, setHelpTopic] = useState<WorkspaceHelpTopicV2 | null>(null);
  const assignmentEditorRef = useRef<HTMLDivElement | null>(null);
  const loadRequestRef = useRef(0);
  const resolvedRequestRef = useRef(0);
  const previewRequestRef = useRef(0);

  const focusAssignmentEditor = useCallback(() => {
    window.setTimeout(() => {
      assignmentEditorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 0);
  }, []);

  const shiftEmployeeIdsKey = uniqueCleanTexts([employeeUid, employeeId, ...employeeIds])
    .filter(isCoreEmployeeIdentifier)
    .join("|");
  const shiftEmployeeIds = useMemo(
    () => shiftEmployeeIdsKey.split("|").filter(Boolean),
    [shiftEmployeeIdsKey]
  );

  const activeTemplates = useMemo(() => templates.filter((template) => boolish(template.active)), [templates]);
  const templateOptions = useMemo(() => {
    const selectedIds = new Set(
      [assignmentForm.shiftTemplateId, exceptionForm.shiftTemplateId].filter(Boolean)
    );
    const source = templates.filter((template) => boolish(template.active) || selectedIds.has(template.id));
    return source.map((template) => ({
      value: template.id,
      label: `${template.name || template.id} - ${formatWindow(template, language)}${boolish(template.active) ? "" : language === "en" ? " (inactive)" : " (متوقف)"}`,
    }));
  }, [assignmentForm.shiftTemplateId, exceptionForm.shiftTemplateId, templates]);

  const selectedTemplate = useMemo(
    () => templates.find((template) => template.id === assignmentForm.shiftTemplateId) || null,
    [assignmentForm.shiftTemplateId, templates],
  );

  const employeeAssignments = useMemo(
    () => assignments.filter((assignment) => {
      const id = cleanText(assignment.employeeId || (assignment as Record<string, unknown>).employee_id);
      return shiftEmployeeIds.includes(id);
    }),
    [assignments, shiftEmployeeIds],
  );

  const employeeExceptions = useMemo(
    () => exceptions.filter((exception) => {
      const id = cleanText(exception.employeeId || (exception as Record<string, unknown>).employee_id);
      return shiftEmployeeIds.includes(id);
    }),
    [exceptions, shiftEmployeeIds],
  );

  const openAssignment = useMemo(
    () => employeeAssignments.find((assignment) => isAssignmentActiveOnDate(assignment, resolvedDate)) || null,
    [employeeAssignments, resolvedDate],
  );

  const canonicalShiftEmployeeId = useMemo(() => {
    const primary = cleanText(employeeId);
    if (isCoreEmployeeIdentifier(primary)) return primary;
    return shiftEmployeeIds[0] || "";
  }, [employeeId, shiftEmployeeIds]);

  const assignmentTargetEmployeeId = useMemo(() => {
    if (assignmentForm.id) {
      const existing = employeeAssignments.find((assignment) => assignment.id === assignmentForm.id);
      const existingEmployeeId = cleanText(existing?.employeeId || (existing as Record<string, unknown> | undefined)?.employee_id);
      if (existingEmployeeId) return existingEmployeeId;
    }
    return canonicalShiftEmployeeId;
  }, [assignmentForm.id, canonicalShiftEmployeeId, employeeAssignments]);

  const load = useCallback(async () => {
    const requestId = ++loadRequestRef.current;
    if (!isVisible) return;
    if (!templatesOnly && !shiftEmployeeIds.length) {
      setTemplates([]);
      setAssignments([]);
      setExceptions([]);
      setResolvedShift(null);
      setError("لا توجد هوية Core صالحة لهذه الموظفة.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const loadAcrossEmployeeIds = async <T,>(loader: (id: string) => Promise<T[]>) => {
        const settled = await Promise.allSettled(shiftEmployeeIds.map(loader));
        const groups: T[][] = [];
        let firstError: unknown = null;
        let successCount = 0;
        settled.forEach((result) => {
          if (result.status === "fulfilled") {
            successCount += 1;
            groups.push(result.value);
          } else {
            firstError ||= result.reason;
          }
        });
        if (!successCount) throw firstError || new Error("core_hr:employee_alias_lookup_failed");
        if (successCount < settled.length) {
          console.warn("Shift Control ignored one or more invalid employee aliases.");
        }
        return groups;
      };

      const [templateRows, assignmentGroups, exceptionGroups] = await Promise.all([
        CoreHrService.listShiftTemplates({ active: "all" }),
        templatesOnly ? Promise.resolve([] as CoreShiftAssignment[][]) : loadAcrossEmployeeIds((id) => CoreHrService.listShiftAssignments({ employeeId: id })),
        templatesOnly ? Promise.resolve([] as CoreScheduleException[][]) : loadAcrossEmployeeIds((id) => CoreHrService.listScheduleExceptions({ employeeId: id })),
      ]);

      const mergeById = <T extends { id: string }>(groups: T[][]) => Array.from(
        new Map(groups.flat().filter((row) => cleanText(row.id)).map((row) => [row.id, row])).values()
      );

      if (requestId !== loadRequestRef.current) return;
      setTemplates(templateRows);
      setAssignments(mergeById(assignmentGroups));
      setExceptions(mergeById(exceptionGroups));

      const firstTemplateId = templateRows.find((template) => boolish(template.active))?.id || "";
      setAssignmentForm((current) => ({ ...current, shiftTemplateId: current.shiftTemplateId || firstTemplateId }));
      setExceptionForm((current) => ({ ...current, shiftTemplateId: current.shiftTemplateId || firstTemplateId }));
    } catch (err) {
      if (requestId !== loadRequestRef.current) return;
      console.warn("shift control load failed", err);
      setError("تعذر تحميل الشفتات من Core.");
    } finally {
      if (requestId === loadRequestRef.current) setLoading(false);
    }
  }, [isVisible, shiftEmployeeIds, templatesOnly]);

  const loadResolvedShift = useCallback(async () => {
    const requestId = ++resolvedRequestRef.current;
    if (!isVisible || templatesOnly || !shiftEmployeeIds.length) {
      setResolvedShift(null);
      return;
    }
    try {
      const resolvedBatch = await CoreHrService.resolveEmployeeShiftsRange({
        employeeIds: shiftEmployeeIds,
        dateFrom: resolvedDate,
        dateTo: resolvedDate,
      });
      if (requestId !== resolvedRequestRef.current) return;
      setResolvedShift(pickBestResolvedShift(resolvedBatch.rows));
    } catch (err) {
      if (requestId !== resolvedRequestRef.current) return;
      console.warn("resolved shift load failed", err);
      setResolvedShift(null);
      setError("تعذر تحميل الشفت المطبق من Core.");
    }
  }, [isVisible, resolvedDate, shiftEmployeeIds, templatesOnly]);

  const refreshAll = useCallback(async () => {
    await load();
    await loadResolvedShift();
  }, [load, loadResolvedShift]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void loadResolvedShift();
  }, [loadResolvedShift]);

  useEffect(() => {
    setAssignments([]);
    setExceptions([]);
    setResolvedShift(null);
    setAssignmentForm(emptyAssignmentForm());
    setExceptionForm(emptyExceptionForm());
    setPreview(null);
    setPreviewKind(null);
    setMessage("");
    setError("");
    setAllowLockedPeriodAdjustment(false);
  }, [shiftEmployeeIdsKey]);

  useEffect(() => {
    previewRequestRef.current += 1;
    setPreviewing(false);
    setPreview(null);
    setPreviewKind(null);
  }, [
    assignmentForm.shiftTemplateId,
    assignmentForm.effectiveFrom,
    assignmentForm.effectiveTo,
    assignmentForm.assignmentType,
    exceptionForm.dateFrom,
    exceptionForm.dateTo,
    exceptionForm.exceptionType,
    exceptionForm.shiftTemplateId,
    exceptionForm.startTime,
    exceptionForm.endTime,
  ]);

  const previewAssignment = async () => {
    setPreview(null);
    setPreviewKind(null);
    if (!assignmentTargetEmployeeId || !assignmentForm.effectiveFrom) return null;
    if (assignmentForm.assignmentType === "temporary" && !assignmentForm.effectiveTo) {
      setError("التعيين المؤقت يحتاج تاريخ نهاية.");
      return null;
    }
    if (assignmentForm.effectiveTo && assignmentForm.effectiveTo < assignmentForm.effectiveFrom) {
      setError("تاريخ نهاية التعيين لا يمكن أن يكون قبل تاريخ البداية.");
      return null;
    }
    const previewTo = assignmentForm.assignmentType === "permanent"
      ? assignmentForm.effectiveFrom
      : assignmentForm.effectiveTo || assignmentForm.effectiveFrom;
    const requestId = ++previewRequestRef.current;
    setPreviewKind("assignment");
    setPreviewing(true);
    try {
      const result = await CoreHrService.previewShiftChange({
        employeeId: assignmentTargetEmployeeId,
        changeType: "assignment",
        effectiveFrom: assignmentForm.effectiveFrom,
        effectiveTo: previewTo,
      });
      if (requestId !== previewRequestRef.current) return null;
      setPreview(result);
      setPreviewKind("assignment");
      setError("");
      return result;
    } catch (err) {
      if (requestId !== previewRequestRef.current) return null;
      console.warn("shift assignment preview failed", err);
      setError("تعذر فحص تأثير تعيين الشفت من Core. لم يتم تنفيذ أي تغيير.");
      throw err;
    } finally {
      if (requestId === previewRequestRef.current) setPreviewing(false);
    }
  };

  const previewException = async () => {
    setPreview(null);
    setPreviewKind(null);
    if (!canonicalShiftEmployeeId || !exceptionForm.dateFrom) return null;
    if (exceptionForm.dateTo && exceptionForm.dateTo < exceptionForm.dateFrom) {
      setError("تاريخ نهاية الاستثناء لا يمكن أن يكون قبل تاريخ البداية.");
      return null;
    }
    if (exceptionForm.exceptionType === "shift" && !exceptionForm.shiftTemplateId) {
      setError("اختر شفت بديل.");
      return null;
    }
    if (exceptionForm.exceptionType === "custom" && (!validTime(exceptionForm.startTime) || !validTime(exceptionForm.endTime) || exceptionForm.startTime === exceptionForm.endTime)) {
      setError("أدخل وقت بداية ونهاية صحيحين ومختلفين للاستثناء المخصص.");
      return null;
    }
    const requestId = ++previewRequestRef.current;
    setPreviewKind("exception");
    setPreviewing(true);
    try {
      const result = await CoreHrService.previewShiftChange({
        employeeId: canonicalShiftEmployeeId,
        changeType: "exception",
        dateFrom: exceptionForm.dateFrom,
        dateTo: exceptionForm.dateTo || exceptionForm.dateFrom,
      });
      if (requestId !== previewRequestRef.current) return null;
      setPreview(result);
      setPreviewKind("exception");
      setError("");
      return result;
    } catch (err) {
      if (requestId !== previewRequestRef.current) return null;
      console.warn("shift exception preview failed", err);
      setError("تعذر فحص تأثير الاستثناء من Core. لم يتم تنفيذ أي تغيير.");
      throw err;
    } finally {
      if (requestId === previewRequestRef.current) setPreviewing(false);
    }
  };

  const previewAllowsSave = (
    result: CoreShiftChangePreview | null,
    kind: "assignment" | "exception",
  ) => {
    if (!result) {
      setError("تعذر إكمال فحص تأثير التغيير؛ لم يتم الحفظ.");
      return false;
    }
    const lockedCount = readNumber(result.lockedPeriodsCount ?? result.locked_periods_count);
    const overlappingExceptions = readNumber(result.overlappingExceptionsCount ?? result.overlapping_exceptions_count);
    if (kind === "exception" && overlappingExceptions > 0) {
      setError("يوجد استثناء نشط متداخل مع الفترة المحددة. ألغِ الاستثناء المتداخل أو غيّر الفترة قبل الحفظ.");
      return false;
    }
    if (lockedCount > 0 && !allowLockedPeriodAdjustment) {
      setError("يوجد فترة رواتب مقفلة. فعّل خيار تسجيل تسوية بعد الإقفال قبل الحفظ.");
      return false;
    }
    return true;
  };

  const saveTemplate = async () => {
    if (!canManage || saving || loading) return;
    if (!templateForm.name.trim()) {
      setError("اسم الشفت مطلوب.");
      return;
    }
    if (!validTime(templateForm.startTime) || !validTime(templateForm.endTime)) {
      setError("وقت بداية ونهاية الشفت مطلوبان بصيغة صحيحة.");
      return;
    }
    if (templateForm.startTime === templateForm.endTime) {
      setError("وقت بداية الشفت ونهايته لا يمكن أن يكونا متطابقين.");
      return;
    }
    const breakMinutes = Number(templateForm.breakMinutes || 0);
    const lateGraceMinutes = Number(templateForm.lateGraceMinutes || 0);
    const attendanceLockAfterMinutes = Number(templateForm.attendanceLockAfterMinutes || 0);
    const overtimeAfterMinutes = Number(templateForm.overtimeAfterMinutes || 0);
    if (![breakMinutes, lateGraceMinutes, attendanceLockAfterMinutes, overtimeAfterMinutes].every(Number.isFinite)) {
      setError("قيم الدقائق في سياسة الشفت يجب أن تكون أرقامًا صحيحة.");
      return;
    }
    if (breakMinutes < 0 || breakMinutes > 720 || lateGraceMinutes < 0 || lateGraceMinutes > 240 || attendanceLockAfterMinutes < 0 || attendanceLockAfterMinutes > 1440 || overtimeAfterMinutes < 0 || overtimeAfterMinutes > 1440) {
      setError("تحقق من مدد الاستراحة والسماح والإغلاق والإضافي؛ القيم خارج النطاق المسموح.");
      return;
    }
    const startMinutes = timeMinutes(templateForm.startTime);
    const endMinutes = timeMinutes(templateForm.endTime);
    const shiftMinutes = startMinutes === null || endMinutes === null
      ? 0
      : endMinutes > startMinutes
        ? endMinutes - startMinutes
        : (24 * 60 - startMinutes) + endMinutes;
    if (breakMinutes >= shiftMinutes) {
      setError("مدة الاستراحة يجب أن تكون أقل من مدة الشفت الفعلية.");
      return;
    }
    if (templateForm.attendanceLockEnabled && attendanceLockAfterMinutes < lateGraceMinutes) {
      setError("مدة إغلاق البصمة يجب أن تكون مساوية لفترة سماح التأخير أو أكبر منها.");
      return;
    }
    setSaving(true);
    setError("");
    setMessage("");
    try {
      await CoreHrService.saveShiftTemplate({
        id: templateForm.id || undefined,
        name: templateForm.name.trim(),
        code: templateForm.code.trim() || null,
        startTime: templateForm.startTime,
        endTime: templateForm.endTime,
        crossesMidnight: crossesMidnight(templateForm.startTime, templateForm.endTime),
        breakMinutes,
        breakPaid: false,
        lateGraceMinutes,
        earlyLeaveGraceMinutes: 0,
        attendanceLockEnabled: templateForm.attendanceLockEnabled,
        attendanceLockAfterMinutes,
        overtimeAfterMinutes,
        active: templateForm.active,
        reason: "تحديث قالب شفت V2",
      });
      setTemplateForm(emptyTemplateForm());
      setPreview(null);
      setPreviewKind(null);
      setMessage("تم حفظ قالب الشفت.");
      window.dispatchEvent(new Event(SHIFT_TEMPLATES_CHANGED_EVENT));
      await refreshAll();
    } catch (err) {
      console.warn("save shift template failed", err);
      setError("تعذر حفظ قالب الشفت.");
    } finally {
      setSaving(false);
    }
  };

  const editTemplate = (template: CoreShiftTemplate) => {
    setError("");
    setMessage("");
    setTemplateForm({
      id: template.id,
      name: template.name || "",
      code: template.code || "",
      startTime: template.startTime || "10:00",
      endTime: template.endTime || "18:00",
      breakMinutes: numberInput(template.breakMinutes),
      lateGraceMinutes: numberInput(template.lateGraceMinutes),
      attendanceLockEnabled: boolish(template.attendanceLockEnabled),
      attendanceLockAfterMinutes: numberInput(template.attendanceLockAfterMinutes, "30"),
      overtimeAfterMinutes: numberInput(template.overtimeAfterMinutes),
      active: boolish(template.active),
    });
  };

  const editAssignment = (assignment: CoreShiftAssignment) => {
    setError("");
    setMessage("");
    if (assignmentStatus(assignment) === "ملغي") {
      setError("لا يمكن تعديل تعيين ملغي. أنشئ تعيينًا جديدًا بدلًا من تعديل سجل ملغي.");
      return;
    }
    const assignmentEnd = cleanText(assignment.effectiveTo || (assignment as Record<string, unknown>).effective_to);
    setAssignmentForm({
      id: assignment.id,
      shiftTemplateId: cleanText(assignment.shiftTemplateId || (assignment as Record<string, unknown>).shift_template_id),
      effectiveFrom: cleanText(assignment.effectiveFrom || (assignment as Record<string, unknown>).effective_from) || todayKey(),
      effectiveTo: assignmentEnd,
      assignmentType: assignmentEnd ? "temporary" : cleanText(assignment.assignmentType || (assignment as Record<string, unknown>).assignment_type) === "temporary" ? "temporary" : "permanent",
      reason: cleanText(assignment.reason) || "تعديل تعيين شفت من إدارة الموظفات",
    });
    setPreview(null);
    setPreviewKind(null);
    setError("");
    setMessage("وضع التعديل نشط: عدّل التعيين ثم اضغط حفظ التعديل.");
    focusAssignmentEditor();
  };

  const startNewAssignment = () => {
    setAssignmentForm((current) => ({
      ...emptyAssignmentForm(),
      shiftTemplateId: current.shiftTemplateId || (selectedTemplate && boolish(selectedTemplate.active) ? selectedTemplate.id : "") || activeTemplates[0]?.id || "",
    }));
    setPreview(null);
    setPreviewKind(null);
    setMessage("جاهز لتعيين شفت جديد. سيتم إغلاق أي تداخل سابق لنفس الموظفة تلقائيًا.");
    focusAssignmentEditor();
  };

  const saveAssignment = async () => {
    if (!canManage) return;
    if (!assignmentTargetEmployeeId) {
      setError("تعذر تحديد هوية الموظفة في Core. أعد تحميل الملف قبل الحفظ.");
      return;
    }
    if (!assignmentForm.shiftTemplateId || !assignmentForm.effectiveFrom || !assignmentForm.reason.trim()) {
      setError("الشفت وتاريخ البداية وسبب التغيير مطلوبة.");
      return;
    }
    if (assignmentForm.assignmentType === "temporary" && !assignmentForm.effectiveTo) {
      setError("التعيين المؤقت يحتاج تاريخ نهاية.");
      return;
    }
    if (assignmentForm.effectiveTo && assignmentForm.effectiveTo < assignmentForm.effectiveFrom) {
      setError("تاريخ نهاية التعيين لا يمكن أن يكون قبل تاريخ البداية.");
      return;
    }
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const result = await previewAssignment();
      if (!previewAllowsSave(result, "assignment")) return;
      const normalizedEffectiveTo = assignmentForm.assignmentType === "permanent" ? null : assignmentForm.effectiveTo || null;
      const payload = {
        employeeId: assignmentTargetEmployeeId,
        shiftTemplateId: assignmentForm.shiftTemplateId,
        effectiveFrom: assignmentForm.effectiveFrom,
        effectiveTo: normalizedEffectiveTo,
        assignmentType: assignmentForm.assignmentType,
        status: "published",
        replaceOverlaps: true,
        reason: assignmentForm.reason,
        snapshot: selectedTemplate || {},
        allowLockedPeriodAdjustment,
      };
      if (assignmentForm.id) {
        await CoreHrService.updateShiftAssignment(assignmentForm.id, payload);
        setMessage("تم تعديل تعيين الشفت للموظفة.");
      } else {
        await CoreHrService.createShiftAssignment(payload);
        setMessage("تم تعيين الشفت للموظفة.");
      }
      setAssignmentForm(emptyAssignmentForm());
      await refreshAll();
    } catch (err) {
      console.warn("save shift assignment failed", err);
      const detail = cleanText((err as Error)?.message);
      setError(detail.includes("securetoken") || detail.includes("auth/")
        ? tr(
            "تعذر حفظ تعيين الشفت لأن جلسة Firebase لا تستطيع تجديد الرمز. سجّل خروج ثم دخول أو أصلح قيود Firebase API Key.",
            "Could not save the shift assignment because the Firebase session cannot refresh its token. Sign out and back in, or fix the Firebase API key restrictions."
          )
        : tr(
            "تعذر حفظ تعيين الشفت. راجع التداخلات أو الصلاحيات.",
            "Could not save the shift assignment. Review overlaps and permissions."
          ));
    } finally {
      setSaving(false);
    }
  };

  const cancelAssignment = async (assignment: CoreShiftAssignment) => {
    if (!canManage) return;
    if (!window.confirm(tr(`إلغاء تعيين الشفت ${assignment.shiftName || "الحالي"}؟`, `Cancel shift assignment ${assignment.shiftName || "current"}?`))) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      await CoreHrService.cancelShiftAssignment(assignment.id, "إلغاء من مساحة الموظفة V2", { allowLockedPeriodAdjustment });
      setPreview(null);
      setPreviewKind(null);
      setMessage("تم إلغاء تعيين الشفت.");
      await refreshAll();
    } catch (err) {
      console.warn("cancel assignment failed", err);
      const detail = cleanText((err as Error)?.message);
      setError(detail.includes("securetoken") || detail.includes("auth/")
        ? tr(
            "تعذر إلغاء التعيين لأن جلسة Firebase لا تستطيع تجديد الرمز. سجّل خروج ثم دخول أو أصلح قيود Firebase API Key.",
            "Could not cancel the assignment because the Firebase session cannot refresh its token. Sign out and back in, or fix the Firebase API key restrictions."
          )
        : tr("تعذر إلغاء تعيين الشفت.", "Could not cancel the shift assignment."));
    } finally {
      setSaving(false);
    }
  };

  const closeAssignment = async (assignment: CoreShiftAssignment) => {
    if (!canManage) return;
    const today = todayKey();
    const effectiveFrom = cleanText(assignment.effectiveFrom || (assignment as Record<string, unknown>).effective_from);
    if (effectiveFrom && today < effectiveFrom) {
      setError("هذا التعيين لم يبدأ بعد. استخدم الإلغاء بدل إنهائه.");
      return;
    }
    if (!window.confirm(tr(`إنهاء تعيين الشفت بنهاية اليوم ${today}؟`, `End the shift assignment at the end of ${today}?`))) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      await CoreHrService.updateShiftAssignment(assignment.id, {
        effectiveTo: today,
        reason: "إنهاء شفت من مساحة الموظفة V2",
        allowLockedPeriodAdjustment,
      });
      setPreview(null);
      setPreviewKind(null);
      setMessage("تم إنهاء الشفت.");
      await refreshAll();
    } catch (err) {
      console.warn("close assignment failed", err);
      setError("تعذر إنهاء الشفت.");
    } finally {
      setSaving(false);
    }
  };

  const createException = async () => {
    if (!canManage) return;
    if (!canonicalShiftEmployeeId) {
      setError("تعذر تحديد هوية الموظفة في Core. أعد تحميل الملف قبل الحفظ.");
      return;
    }
    if (!exceptionForm.dateFrom || !exceptionForm.dateTo) {
      setError("تاريخ الاستثناء مطلوب.");
      return;
    }
    if (exceptionForm.dateTo < exceptionForm.dateFrom) {
      setError("تاريخ نهاية الاستثناء لا يمكن أن يكون قبل تاريخ البداية.");
      return;
    }
    if (exceptionForm.exceptionType === "shift" && !exceptionForm.shiftTemplateId) {
      setError("اختر شفت بديل.");
      return;
    }
    if (exceptionForm.exceptionType === "custom") {
      if (!validTime(exceptionForm.startTime) || !validTime(exceptionForm.endTime)) {
        setError("وقت البداية والنهاية مطلوبان للاستثناء المخصص.");
        return;
      }
      if (exceptionForm.startTime === exceptionForm.endTime) {
        setError("وقت بداية الاستثناء ونهايته لا يمكن أن يكونا متطابقين.");
        return;
      }
    }
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const result = await previewException();
      if (!previewAllowsSave(result, "exception")) return;
      await CoreHrService.createScheduleException({
        employeeId: canonicalShiftEmployeeId,
        dateFrom: exceptionForm.dateFrom,
        dateTo: exceptionForm.dateTo,
        exceptionType: exceptionForm.exceptionType,
        shiftTemplateId: exceptionForm.exceptionType === "shift" ? exceptionForm.shiftTemplateId : null,
        enabled: exceptionForm.exceptionType !== "off",
        startTime: exceptionForm.exceptionType === "custom" ? exceptionForm.startTime : null,
        endTime: exceptionForm.exceptionType === "custom" ? exceptionForm.endTime : null,
        note: exceptionForm.note,
        status: "approved",
        allowLockedPeriodAdjustment,
      });
      setExceptionForm(emptyExceptionForm());
      setMessage("تم حفظ الاستثناء.");
      await refreshAll();
    } catch (err) {
      console.warn("create exception failed", err);
      setError("تعذر حفظ الاستثناء.");
    } finally {
      setSaving(false);
    }
  };

  const cancelException = async (exception: CoreScheduleException) => {
    if (!canManage) return;
    if (!window.confirm(tr(`إلغاء استثناء ${exception.dateFrom}؟`, `Cancel exception ${exception.dateFrom}?`))) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      await CoreHrService.updateScheduleException(
        exception.id,
        {
          status: "cancelled",
          enabled: false,
          note: "إلغاء من مساحة الموظفة V2",
          allowLockedPeriodAdjustment,
        },
        cleanText(exception.employeeId || (exception as Record<string, unknown>).employee_id) || canonicalShiftEmployeeId
      );
      setPreview(null);
      setPreviewKind(null);
      setMessage("تم إلغاء الاستثناء.");
      await refreshAll();
    } catch (err) {
      console.warn("cancel exception failed", err);
      setError("تعذر إلغاء الاستثناء.");
    } finally {
      setSaving(false);
    }
  };

  const restoreException = async (exception: CoreScheduleException) => {
    if (!canManage) return;
    if (!isCancelledScheduleException(exception)) {
      setError("يمكن استعادة الاستثناءات الملغاة فقط.");
      return;
    }
    const payload = buildScheduleExceptionRestorePayload(exception);
    const confirmation = language === "en"
      ? `Restore the cancelled exception starting ${exception.dateFrom || "on the selected date"} as a new active Core record?`
      : getScheduleExceptionRestoreConfirmationMessage(exception, todayKey());
    if (!window.confirm(confirmation)) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      await CoreHrService.createScheduleException({
        ...payload,
        allowLockedPeriodAdjustment,
      });
      await refreshAll();
      window.dispatchEvent(
        new CustomEvent(SCHEDULE_EXCEPTION_CHANGED_EVENT, {
          detail: {
            employeeId: payload.employeeId,
            restoredFromExceptionId: exception.id,
          },
        })
      );
      setMessage("تمت استعادة الاستثناء كسجل Core نشط جديد.");
    } catch (err) {
      console.warn("restore exception failed", err);
      const code = cleanText((err as { code?: string })?.code);
      const detail = cleanText((err as Error)?.message);
      setError(code.includes("schedule_exception_conflict")
        ? tr(
            "يوجد استثناء نشط آخر يتداخل مع هذا الاستثناء. راجعه أولًا قبل الاستعادة.",
            "Another active exception overlaps this one. Review the overlapping exception before restoring."
          )
        : detail.includes("securetoken") || detail.includes("auth/")
          ? tr(
              "تعذر استعادة الاستثناء لأن جلسة Firebase لا تستطيع تجديد الرمز. سجّل خروج ثم دخول أو أصلح قيود Firebase API Key.",
              "Could not restore the exception because the Firebase session cannot refresh its token. Sign out and back in, or fix the Firebase API key restrictions."
            )
          : tr(
              "تعذر استعادة الاستثناء من Core. راجع التداخلات أو الصلاحيات.",
              "Could not restore the exception from Core. Review overlaps and permissions."
            ));
    } finally {
      setSaving(false);
    }
  };

  const visibleExceptions = useMemo(
    () => filterScheduleExceptionsForView(employeeExceptions, exceptionFilter),
    [employeeExceptions, exceptionFilter]
  );
  const exceptionFilterOptions: Array<{ value: ScheduleExceptionFilter; label: string }> = [
    { value: "current", label: t("الحالية") },
    { value: "cancelled", label: t("الملغاة") },
    { value: "all", label: t("الكل") },
  ];

  if (!isVisible) return null;

  const source = cleanText(resolvedShift?.source);
  const resolvedExceptionType = cleanText(resolvedShift?.exceptionType || resolvedShift?.exception_type);
  const resolvedShiftName = cleanText(resolvedShift?.shiftName || resolvedShift?.shift_name);
  const openAssignmentName = assignmentShiftName(openAssignment, templates);
  const openAssignmentWindow = openAssignment ? formatWindow(assignmentShiftRecord(openAssignment, templates), language) : t("لا يوجد");
  const resolvedLabel = source === "exception"
    ? "استثناء يومي"
    : source === "weekly_rest_work_assignment"
      ? "عمل استثنائي في يوم الراحة"
      : source === "weekly_schedule"
        ? "جدول الدوام الأسبوعي"
        : source === "assignment"
          ? "شفت افتراضي"
          : "لا يوجد";
  const resolvedStatus = resolvedExceptionType === "off" || (source === "weekly_schedule" && Number(resolvedShift?.active) !== 1)
    ? "مغلق اليوم"
    : source === "none" || !source
      ? "لا يوجد شفت Core"
      : "مطبق";
  const activeOrUpcomingAssignments = employeeAssignments.filter((assignment) => {
    const label = assignmentStatus(assignment);
    return label === "نشط" || label === "مجدول";
  });
  const cancelledAssignments = employeeAssignments.filter((assignment) => assignmentStatus(assignment) === "ملغي");
  const archivedAssignments = employeeAssignments.filter((assignment) => !activeOrUpcomingAssignments.includes(assignment) && assignmentStatus(assignment) !== "ملغي");
  const renderAssignmentRow = (assignment: CoreShiftAssignment) => {
    const label = assignmentStatus(assignment);
    const isCancelled = label === "ملغي";
    return [
      <strong key="name">{assignmentShiftName(assignment, templates) || assignment.shiftTemplateId || t("الشفت")}</strong>,
      formatWindow(assignmentShiftRecord(assignment, templates), language),
      `${assignment.effectiveFrom} - ${assignment.effectiveTo || t("مفتوح")}`,
      <WorkspaceStatusBadgeV2 key="status" tone={assignmentTone(assignment)}>{t(label)}</WorkspaceStatusBadgeV2>,
      <div key="actions" className="dsv2-cluster">
        <button type="button" className="dsv2-btn dsv2-btn--secondary dsv2-btn--sm" onClick={() => editAssignment(assignment)} disabled={!canManage || saving || isCancelled}>{t("تعديل هذا التعيين")}</button>
        <button type="button" className="dsv2-btn dsv2-btn--secondary dsv2-btn--sm" onClick={() => void closeAssignment(assignment)} disabled={!canManage || saving || label !== "نشط"}>{t("إنهاء اليوم")}</button>
        <button type="button" className="dsv2-btn dsv2-btn--danger dsv2-btn--sm" onClick={() => void cancelAssignment(assignment)} disabled={!canManage || saving || isCancelled}>{t("إلغاء")}</button>
      </div>,
    ];
  };

  return (
    <div className={`dsv2-ew-tab-panel dsv2-ew-live-shifts${templatesOnly ? " dsv2-shift-templates-only" : ""}`}>
      <WorkspaceTabHeaderV2
        title={templatesOnly ? t("قوالب الشفتات") : t("قوالب الشفتات والاستثناءات")}
        description={templatesOnly ? tr("إدارة قوالب المنشأة دون الحاجة إلى موظفة موجودة.", "Manage salon shift templates without an existing employee.") : t("أنشئ القوالب وسياسات الحضور هنا، ثم وزّعها على أيام الأسبوع من جدول الدوام الموجود في نفس الصفحة.")}
        badge={
          <div className="dsv2-cluster">
            <WorkspaceStatusBadgeV2 tone={canManage ? "success" : "gold"}>{canManage ? tr("قابل للتعديل", "Editable") : t("عرض فقط")}</WorkspaceStatusBadgeV2>
            <WorkspaceHelpButtonV2 label={t("شرح قوالب الشفتات والاستثناءات")} onClick={() => setHelpTopic(SHIFT_CONTROL_HELP_TOPICS.overview)} />
          </div>
        }
      />

      {error ? <WorkspaceNoticeV2 title={t("تعذر تنفيذ العملية")} description={t(error)} tone="danger" /> : null}
      {message ? <WorkspaceNoticeV2 title={t("تم التحديث")} description={t(message)} tone="success" /> : null}

      {templatesOnly ? (
        <button type="button" className="dsv2-btn dsv2-btn--secondary" onClick={() => void refreshAll()} disabled={loading || saving}>{t("تحديث")}</button>
      ) : null}
      {!templatesOnly && <>
      {canManage ? (
        <WorkspaceCardV2
          title={t("تغييرات تمس فترة رواتب مقفلة")}
          description={t("اترك هذا الخيار مغلقًا في الوضع الطبيعي. فعّله فقط عندما تريد السماح لـ Core بحفظ التغيير مع إنشاء تسوية بعد الإقفال بدل تعديل الراتب المقفل بصمت.")}
        >
          <WorkspaceSwitchV2
            checked={allowLockedPeriodAdjustment}
            onChange={setAllowLockedPeriodAdjustment}
            disabled={saving}
            label={t("السماح بتسجيل تسوية بعد إقفال الرواتب")}
            description={allowLockedPeriodAdjustment
              ? tr("مفعّل: إذا مسّ التغيير فترة مقفلة فسيُسجّل Core تسوية مستقلة للمراجعة.", "Enabled: if the change affects a locked payroll period, Core will record a separate adjustment for review.")
              : tr("غير مفعّل: أي تغيير يمس فترة مقفلة سيتم رفضه.", "Disabled: any change affecting a locked payroll period will be rejected.")}
          />
        </WorkspaceCardV2>
      ) : null}

      <WorkspaceCardV2
        title={t("الشفت المطبق الآن")}
        description={t("هذه هي المعلومة الأساسية: الشفت الذي سيُستخدم في الحضور والراتب لهذا اليوم.")}
        actions={
          <>
            <WorkspaceHelpButtonV2 label={t("شرح الشفت المطبق الآن")} onClick={() => setHelpTopic(SHIFT_CONTROL_HELP_TOPICS.appliedShift)} />
            <button type="button" className="dsv2-btn dsv2-btn--secondary" onClick={() => void refreshAll()} disabled={loading || saving}>{t("تحديث")}</button>
          </>
        }
      >
        <div className="dsv2-filter-bar">
          <DashboardFieldV2 id="shift-resolved-date" label={t("تاريخ الفحص")}>
            <DashboardDatePickerV2 id="shift-resolved-date" value={resolvedDate} onChange={setResolvedDate} disabled={loading || saving} />
          </DashboardFieldV2>
          <DashboardFieldV2 id="shift-resolved-employee" label={t("الموظفة")}>
            <input id="shift-resolved-employee" className="dsv2-input" value={employeeName || employeeId} readOnly />
          </DashboardFieldV2>
        </div>
        <div className="dsv2-grid dsv2-grid--metrics">
          <WorkspaceMetricV2
            label={t("الشفت")}
            value={resolvedShiftName || (source === "assignment" ? openAssignmentName : "") || (resolvedStatus === "مغلق اليوم" ? t("راحة أسبوعية") : t("لا يوجد"))}
            note={source === "assignment" && openAssignment ? `${openAssignment.effectiveFrom} - ${openAssignment.effectiveTo || t("مفتوح")}` : t(resolvedStatus)}
            tone={source === "exception" ? "gold" : source === "weekly_rest_work_assignment" || source === "weekly_schedule" || source === "assignment" ? "success" : "neutral"}
          />
          <WorkspaceMetricV2 label={t("الوقت")} value={resolvedStatus === "مغلق اليوم" ? t("راحة") : source === "assignment" && openAssignment ? openAssignmentWindow : formatWindow(resolvedShift, language)} note={resolvedStatus === "مغلق اليوم" ? tr("لا يوجد دوام مطلوب", "No work required") : tr("وقت الدوام الفعلي", "Effective working time")} tone="dark" />
          <WorkspaceMetricV2 label={t("المصدر")} value={t(resolvedLabel)} note={source === "exception" ? t(exceptionTypeLabel(resolvedExceptionType)) : tr("الاستثناء ثم جدول الأسبوع ثم الشفت الافتراضي", "Exception, then weekly schedule, then fallback shift")} tone={source === "exception" ? "gold" : source === "weekly_rest_work_assignment" || source === "weekly_schedule" || source === "assignment" ? "success" : "neutral"} />
          <WorkspaceMetricV2
            label={t("مرونة الحضور")}
            value={tr(`${readNumber(resolvedShift?.lateGraceMinutes ?? resolvedShift?.late_grace_minutes)} دقيقة`, `${readNumber(resolvedShift?.lateGraceMinutes ?? resolvedShift?.late_grace_minutes)} min`)}
            note={t("تسمح بالحضور المتأخر، لكن الدقائق غير المعوضة تُحسب")}
            tone="gold"
          />
          <WorkspaceMetricV2
            label={t("إغلاق البصمة")}
            value={boolish(resolvedShift?.attendanceLockEnabled ?? resolvedShift?.attendance_lock_enabled)
              ? tr(`بعد ${readNumber(resolvedShift?.attendanceLockAfterMinutes ?? resolvedShift?.attendance_lock_after_minutes)} دقيقة`, `After ${readNumber(resolvedShift?.attendanceLockAfterMinutes ?? resolvedShift?.attendance_lock_after_minutes)} min`)
              : t("غير مفعّل")}
            note={t("إغلاق بصمة الحضور فقط؛ الانصراف يبقى متاحًا")}
            tone={boolish(resolvedShift?.attendanceLockEnabled ?? resolvedShift?.attendance_lock_enabled) ? "danger" : "neutral"}
          />
        </div>
      </WorkspaceCardV2>

      <details className="dsv2-details-block">
        <summary>{t("التعيينات القديمة والاحتياطية")}</summary>
        <WorkspaceNoticeV2
          title={t("للتوافق مع البيانات القديمة فقط")}
          description={t("المصدر الأساسي الآن هو جدول الدوام الأسبوعي. استخدم التعيين الاحتياطي فقط لموظفة قديمة لا يوجد لها جدول أسبوعي، واستخدم الاستثناء لتغيير يوم أو فترة محددة.")}
          tone="gold"
        />
        <div ref={assignmentEditorRef}>
        <WorkspaceCardV2
          title={assignmentForm.id ? tr("تعديل تعيين احتياطي", "Edit fallback assignment") : tr("تعيين شفت احتياطي", "Fallback shift assignment")}
          description={assignmentForm.id ? tr("تعديل تعيين قديم موجود.", "Edit an existing legacy assignment.") : tr("لا يُستخدم عند وجود جدول دوام أسبوعي للموظفة.", "Do not use this when the staff member has a weekly work schedule.")}
          actions={<WorkspaceHelpButtonV2 label={t("شرح تعيين الشفت الاحتياطي")} onClick={() => setHelpTopic(SHIFT_CONTROL_HELP_TOPICS.fallbackAssignment)} />}
        >
          {assignmentForm.id ? (
            <WorkspaceNoticeV2
              title={t("وضع التعديل نشط")}
              description={t("التعديل الآن على التعيين الذي اخترته من جدول تعيينات الموظفة. اضغط حفظ التعديل أو إلغاء التعديل.")}
              tone="gold"
            />
          ) : null}
          <div className="dsv2-form-grid">
            <DashboardFieldV2 id="shift-assignment-template" label={t("الشفت المطلوب")} required>
              <DashboardSelectV2 id="shift-assignment-template" options={templateOptions} value={assignmentForm.shiftTemplateId} onChange={(value) => setAssignmentForm((current) => ({ ...current, shiftTemplateId: value }))} disabled={!canManage || saving || !templateOptions.length} placeholder={t("اختر الشفت")} />
            </DashboardFieldV2>
            <DashboardFieldV2 id="shift-assignment-from" label={t("يبدأ من")} required>
              <DashboardDatePickerV2 id="shift-assignment-from" value={assignmentForm.effectiveFrom} onChange={(value) => setAssignmentForm((current) => ({ ...current, effectiveFrom: value }))} disabled={!canManage || saving} />
            </DashboardFieldV2>
            <DashboardFieldV2 id="shift-assignment-type" label={t("المدة")}>
              <DashboardSelectV2
                id="shift-assignment-type"
                options={[{ value: "permanent", label: t("دائم / مفتوح") }, { value: "temporary", label: t("مؤقت / له نهاية") }]}
                value={assignmentForm.assignmentType}
                onChange={(value) => setAssignmentForm((current) => ({
                  ...current,
                  assignmentType: value === "temporary" ? "temporary" : "permanent",
                  effectiveTo: value === "temporary" ? current.effectiveTo : "",
                }))}
                disabled={!canManage || saving}
              />
            </DashboardFieldV2>
            <DashboardFieldV2 id="shift-assignment-to" label={t("ينتهي في")} required={assignmentForm.assignmentType === "temporary"}>
              <DashboardDatePickerV2
                id="shift-assignment-to"
                value={assignmentForm.assignmentType === "permanent" ? "" : assignmentForm.effectiveTo}
                onChange={(value) => setAssignmentForm((current) => ({ ...current, effectiveTo: value, assignmentType: value ? "temporary" : current.assignmentType }))}
                disabled={!canManage || saving || assignmentForm.assignmentType === "permanent"}
                clearable
              />
            </DashboardFieldV2>
          </div>
          {assignmentForm.assignmentType === "permanent" ? (
            <WorkspaceNoticeV2
              title={t("تعيين مفتوح")}
              description={t("عند اختيار دائم يتم تجاهل تاريخ النهاية وحفظ التعيين كمفتوح. إذا تحتاج نهاية محددة اختر مؤقت.")}
              tone="gold"
            />
          ) : null}
          <DashboardFieldV2 id="shift-assignment-reason" label={t("سبب التغيير")} required>
            <input id="shift-assignment-reason" className="dsv2-input" value={assignmentForm.reason} onChange={(event) => setAssignmentForm((current) => ({ ...current, reason: event.target.value }))} disabled={!canManage || saving} />
          </DashboardFieldV2>
          {preview && previewKind === "assignment" ? (
            <WorkspaceNoticeV2
              title={t("تأثير الحفظ المتوقع")}
              description={shiftPreviewDescription(preview, language)}
              tone={readNumber(preview.lockedPeriodsCount ?? preview.locked_periods_count) ? "danger" : "success"}
            />
          ) : null}
          <div className="dsv2-cluster">
            <button type="button" className="dsv2-btn dsv2-btn--secondary" onClick={() => void previewAssignment().catch(() => undefined)} disabled={!canManage || saving || previewing || !assignmentForm.shiftTemplateId}>{previewing && previewKind !== "exception" ? tr("جاري الفحص...", "Checking...") : tr("فحص قبل الحفظ", "Check before saving")}</button>
            {assignmentForm.id ? <button type="button" className="dsv2-btn dsv2-btn--secondary" onClick={startNewAssignment} disabled={saving}>{t("إلغاء التعديل")}</button> : null}
            <button type="button" className="dsv2-btn dsv2-btn--primary" onClick={() => void saveAssignment()} disabled={!canManage || saving || !templateOptions.length}>{assignmentForm.id ? tr("حفظ تعديل الشفت", "Save shift assignment") : tr("تعيين الشفت", "Assign shift")}</button>
          </div>
        </WorkspaceCardV2>
      </div>

      <WorkspaceCardV2
        title={t("تعيينات الموظفة")}
        description={t("يعرض الحالي والقادم فقط. السجل القديم موجود أسفل الجدول لتقليل التشويش.")}
        actions={<WorkspaceHelpButtonV2 label={t("شرح تعيينات الموظفة")} onClick={() => setHelpTopic(SHIFT_CONTROL_HELP_TOPICS.employeeAssignments)} />}
      >
        <WorkspaceTableV2
          headers={["الشفت", "الوقت", "الفترة", "الحالة", "الإجراء"]}
          rows={activeOrUpcomingAssignments.map(renderAssignmentRow)}
          emptyText={t("لا يوجد شفت نشط أو قادم لهذه الموظفة.")}
        />
        {archivedAssignments.length ? (
          <details className="dsv2-details-block">
            <summary>{tr(`عرض السجل التاريخي والمنتهي (${archivedAssignments.length})`, `Show historical and ended assignments (${archivedAssignments.length})`)}</summary>
            <WorkspaceTableV2
              headers={["الشفت", "الوقت", "الفترة", "الحالة", "الإجراء"]}
              rows={archivedAssignments.map(renderAssignmentRow)}
              emptyText={t("لا يوجد سجل تاريخي.")}
            />
          </details>
        ) : null}
        {cancelledAssignments.length ? (
          <details className="dsv2-details-block">
            <summary>{tr(`عرض التعيينات الملغية (${cancelledAssignments.length})`, `Show cancelled assignments (${cancelledAssignments.length})`)}</summary>
            <WorkspaceTableV2
              headers={["الشفت", "الوقت", "الفترة", "الحالة", "الإجراء"]}
              rows={cancelledAssignments.map(renderAssignmentRow)}
              emptyText={t("لا توجد تعيينات ملغية.")}
            />
          </details>
        ) : null}
      </WorkspaceCardV2>
      </details>

      </>}
      <details className="dsv2-details-block" open>
        <summary>{templatesOnly ? t("قوالب الشفتات") : t("إدارة قوالب الشفتات والاستثناءات")}</summary>
        <div className={templatesOnly ? "dsv2-grid" : "dsv2-grid dsv2-grid--two"}>
          <WorkspaceCardV2
            title={templateForm.id ? tr("تعديل قالب شفت", "Edit shift template") : tr("إنشاء قالب شفت", "Create shift template")}
            description={t("القالب عام ويؤثر على أي موظفة تستخدمه. لا تعدله إلا إذا تريد تغيير القالب نفسه للجميع.")}
            actions={<WorkspaceHelpButtonV2 label={t("شرح إنشاء قالب الشفت")} onClick={() => setHelpTopic(SHIFT_CONTROL_HELP_TOPICS.shiftTemplate)} />}
          >
            <WorkspaceNoticeV2
              title={t("تنبيه")}
              description={t("لتغيير شفت يوم أسبوعي استخدم جدول الدوام أعلى هذه الصفحة. لتغيير يوم أو فترة محددة استخدم الاستثناء؛ تعديل القالب يغيّر السياسة العامة لكل من يستخدمه.")}
              tone="gold"
            />
            <div className="dsv2-form-grid">
              <DashboardFieldV2 id="shift-template-name" label={t("اسم الشفت")} required>
                <input id="shift-template-name" className="dsv2-input" value={templateForm.name} onChange={(event) => setTemplateForm((current) => ({ ...current, name: event.target.value }))} disabled={!canManage || saving} placeholder={t("الشفت الصباحي")} />
              </DashboardFieldV2>
              <DashboardFieldV2 id="shift-template-code" label={t("الكود")}>
                <input id="shift-template-code" className="dsv2-input" value={templateForm.code} onChange={(event) => setTemplateForm((current) => ({ ...current, code: event.target.value }))} disabled={!canManage || saving} placeholder="AM" />
              </DashboardFieldV2>
              <DashboardFieldV2 id="shift-template-start" label={t("البداية")} required>
                <DashboardTimeInputV2 id="shift-template-start" clock="12h" className="dsv2-input" value={templateForm.startTime} onChange={(event) => setTemplateForm((current) => ({ ...current, startTime: event.target.value }))} disabled={!canManage || saving} />
              </DashboardFieldV2>
              <DashboardFieldV2 id="shift-template-end" label={t("النهاية")} required>
                <DashboardTimeInputV2 id="shift-template-end" clock="12h" className="dsv2-input" value={templateForm.endTime} onChange={(event) => setTemplateForm((current) => ({ ...current, endTime: event.target.value }))} disabled={!canManage || saving} />
              </DashboardFieldV2>
              <DashboardFieldV2 id="shift-template-break" label={t("مدة الاستراحة (دقيقة)")}>
                <DashboardNumberInputV2 id="shift-template-break" className="dsv2-input" min="0" max="720" value={templateForm.breakMinutes} onChange={(event) => setTemplateForm((current) => ({ ...current, breakMinutes: event.target.value }))} disabled={!canManage || saving} />
              </DashboardFieldV2>
              <DashboardFieldV2 id="shift-template-overtime" label={t("بدء الإضافي بعد (دقيقة)")}>
                <DashboardNumberInputV2 id="shift-template-overtime" className="dsv2-input" min="0" max="1440" value={templateForm.overtimeAfterMinutes} onChange={(event) => setTemplateForm((current) => ({ ...current, overtimeAfterMinutes: event.target.value }))} disabled={!canManage || saving} />
              </DashboardFieldV2>
              <DashboardFieldV2 id="shift-template-late" label={t("فترة سماح التأخير")}>
                <DashboardNumberInputV2 id="shift-template-late" className="dsv2-input" min="0" max="240" value={templateForm.lateGraceMinutes} onChange={(event) => setTemplateForm((current) => ({ ...current, lateGraceMinutes: event.target.value }))} disabled={!canManage || saving} />
              </DashboardFieldV2>
              <DashboardFieldV2 id="shift-template-lock-after" label={t("إغلاق بصمة الحضور بعد")}>
                <DashboardNumberInputV2 id="shift-template-lock-after" className="dsv2-input" min={Number(templateForm.lateGraceMinutes || 0)} max="1440" value={templateForm.attendanceLockAfterMinutes} onChange={(event) => setTemplateForm((current) => ({ ...current, attendanceLockAfterMinutes: event.target.value }))} disabled={!canManage || saving || !templateForm.attendanceLockEnabled} />
              </DashboardFieldV2>
            </div>
            <WorkspaceNoticeV2
              title={t("لا يوجد سماح خروج مبكر")}
              description={t("الخروج قبل نهاية الشفت يُحسب من أول دقيقة. سماح التأخير مرونة للحضور فقط، ويجب تعويض التأخير عند الانصراف.")}
              tone="neutral"
            />
            <WorkspaceSwitchV2
              checked={templateForm.attendanceLockEnabled}
              onChange={(value) => setTemplateForm((current) => ({ ...current, attendanceLockEnabled: value }))}
              disabled={!canManage || saving}
              label={t("إغلاق بصمة الحضور المتأخرة")}
              description={t("عند تجاوز المدة المحددة تُقفل بصمة الحضور وتُسجل الموظفة غائبة تلقائيًا، بينما يبقى تسجيل الانصراف متاحًا لمن بصمت حضورًا.")}
            />
            <WorkspaceSwitchV2 checked={templateForm.active} onChange={(value) => setTemplateForm((current) => ({ ...current, active: value }))} disabled={!canManage || saving} label={t("القالب نشط")} />
            <div className="dsv2-cluster">
              <button type="button" className="dsv2-btn dsv2-btn--secondary" onClick={() => { setTemplateForm(emptyTemplateForm()); setError(""); setMessage(""); setPreview(null); }} disabled={saving}>{t("تفريغ")}</button>
              <button type="button" className="dsv2-btn dsv2-btn--primary" onClick={() => void saveTemplate()} disabled={!canManage || saving || loading}>{t("حفظ القالب")}</button>
            </div>
          </WorkspaceCardV2>

          {!templatesOnly && <WorkspaceCardV2
            title={t("استثناء شفت")}
            description={t("استخدمه لراحة يوم، شفت بديل، أو وقت مخصص لفترة محددة.")}
            actions={<WorkspaceHelpButtonV2 label={t("شرح استثناء الشفت")} onClick={() => setHelpTopic(SHIFT_CONTROL_HELP_TOPICS.shiftException)} />}
          >
            <div className="dsv2-form-grid">
              <DashboardFieldV2 id="shift-exception-type" label={t("نوع الاستثناء")}>
                <DashboardSelectV2
                  id="shift-exception-type"
                  options={[{ value: "shift", label: t("شفت بديل") }, { value: "custom", label: t("وقت مخصص") }, { value: "off", label: t("راحة") }]}
                  value={exceptionForm.exceptionType}
                  onChange={(value) => setExceptionForm((current) => {
                    const exceptionType: ExceptionForm["exceptionType"] = value === "custom" ? "custom" : value === "off" ? "off" : "shift";
                    return {
                      ...current,
                      exceptionType,
                      shiftTemplateId: exceptionType === "shift" ? current.shiftTemplateId : "",
                      startTime: exceptionType === "custom" ? current.startTime : "10:00",
                      endTime: exceptionType === "custom" ? current.endTime : "18:00",
                    };
                  })}
                  disabled={!canManage || saving}
                />
              </DashboardFieldV2>
              <DashboardFieldV2 id="shift-exception-template" label={t("الشفت البديل")}>
                <DashboardSelectV2 id="shift-exception-template" options={templateOptions} value={exceptionForm.shiftTemplateId} onChange={(value) => setExceptionForm((current) => ({ ...current, shiftTemplateId: value }))} disabled={!canManage || saving || exceptionForm.exceptionType !== "shift" || !templateOptions.length} placeholder={t("اختر الشفت")} />
              </DashboardFieldV2>
              <DashboardFieldV2 id="shift-exception-from" label={t("من تاريخ")} required>
                <DashboardDatePickerV2 id="shift-exception-from" value={exceptionForm.dateFrom} onChange={(value) => setExceptionForm((current) => ({ ...current, dateFrom: value, dateTo: current.dateTo || value }))} disabled={!canManage || saving} />
              </DashboardFieldV2>
              <DashboardFieldV2 id="shift-exception-to" label={t("إلى تاريخ")} required>
                <DashboardDatePickerV2 id="shift-exception-to" value={exceptionForm.dateTo} onChange={(value) => setExceptionForm((current) => ({ ...current, dateTo: value }))} disabled={!canManage || saving} />
              </DashboardFieldV2>
              <DashboardFieldV2 id="shift-exception-start" label={t("بداية مخصصة")} required={exceptionForm.exceptionType === "custom"}>
                <DashboardTimeInputV2 id="shift-exception-start" clock="12h" className="dsv2-input" value={exceptionForm.startTime} onChange={(event) => setExceptionForm((current) => ({ ...current, startTime: event.target.value }))} disabled={!canManage || saving || exceptionForm.exceptionType !== "custom"} />
              </DashboardFieldV2>
              <DashboardFieldV2 id="shift-exception-end" label={t("نهاية مخصصة")} required={exceptionForm.exceptionType === "custom"}>
                <DashboardTimeInputV2 id="shift-exception-end" clock="12h" className="dsv2-input" value={exceptionForm.endTime} onChange={(event) => setExceptionForm((current) => ({ ...current, endTime: event.target.value }))} disabled={!canManage || saving || exceptionForm.exceptionType !== "custom"} />
              </DashboardFieldV2>
            </div>
            <DashboardFieldV2 id="shift-exception-note" label={t("ملاحظة")}>
              <input id="shift-exception-note" className="dsv2-input" value={exceptionForm.note} onChange={(event) => setExceptionForm((current) => ({ ...current, note: event.target.value }))} disabled={!canManage || saving} />
            </DashboardFieldV2>
            {preview && previewKind === "exception" ? (
              <WorkspaceNoticeV2
                title={t("تأثير الاستثناء المتوقع")}
                description={shiftPreviewDescription(preview, language)}
                tone={readNumber(preview.lockedPeriodsCount ?? preview.locked_periods_count) ? "danger" : "success"}
              />
            ) : null}
            <div className="dsv2-cluster">
              <button type="button" className="dsv2-btn dsv2-btn--secondary" onClick={() => void previewException().catch(() => undefined)} disabled={!canManage || saving || previewing}>{previewing && previewKind !== "assignment" ? tr("جاري الفحص...", "Checking...") : tr("فحص الاستثناء", "Check exception")}</button>
              <button type="button" className="dsv2-btn dsv2-btn--primary" onClick={() => void createException()} disabled={!canManage || saving}>{t("حفظ الاستثناء")}</button>
            </div>
          </WorkspaceCardV2>}
        </div>

        <div className={templatesOnly ? "dsv2-grid" : "dsv2-grid dsv2-grid--two"}>
          <WorkspaceCardV2
            title={t("قوالب الشفتات")}
            description={t("القوالب الفعلية المحملة من Core.")}
            actions={<WorkspaceHelpButtonV2 label={t("شرح قائمة قوالب الشفتات")} onClick={() => setHelpTopic(SHIFT_CONTROL_HELP_TOPICS.templatesList)} />}
          >
            <WorkspaceTableV2
              headers={["القالب", "الوقت", "مرونة الحضور", "إغلاق البصمة", "الحالة", "الإجراء"]}
              rows={templates.map((template) => [
                <strong key="name">{template.name}</strong>,
                formatWindow(template, language),
                tr(`${readNumber(template.lateGraceMinutes)} دقيقة`, `${readNumber(template.lateGraceMinutes)} min`),
                boolish(template.attendanceLockEnabled) ? tr(`بعد ${readNumber(template.attendanceLockAfterMinutes)} دقيقة`, `After ${readNumber(template.attendanceLockAfterMinutes)} min`) : t("غير مفعّل"),
                <WorkspaceStatusBadgeV2 key="status" tone={boolish(template.active) ? "success" : "danger"}>{boolish(template.active) ? t("نشط") : tr("متوقف", "Inactive")}</WorkspaceStatusBadgeV2>,
                <button key="edit" type="button" className="dsv2-btn dsv2-btn--secondary dsv2-btn--sm" onClick={() => editTemplate(template)} disabled={!canManage || saving}>{t("تعديل القالب")}</button>,
              ])}
              emptyText={loading ? tr("جاري تحميل القوالب...", "Loading templates...") : error ? tr("تعذر التحقق من القوالب.", "Could not verify templates.") : t("لا توجد قوالب شفتات.")}
            />
          </WorkspaceCardV2>

          {!templatesOnly && <WorkspaceCardV2
            title={t("استثناءات الموظفة")}
            description={t("الأولوية للاستثناء قبل الشفت الأساسي.")}
            actions={
              <div className="dsv2-cluster">
                <div className="dsv2-ew-segmented" role="tablist" aria-label={t("فلتر الاستثناءات")}>
                  {exceptionFilterOptions.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className={exceptionFilter === option.value ? "is-active" : ""}
                      onClick={() => setExceptionFilter(option.value)}
                      disabled={loading || saving}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
                <WorkspaceHelpButtonV2 label={t("شرح استثناءات الموظفة")} onClick={() => setHelpTopic(SHIFT_CONTROL_HELP_TOPICS.exceptionsList)} />
              </div>
            }
          >
            <WorkspaceTableV2
              headers={["النوع", "الفترة", "الوقت", "الحالة", "الإجراء"]}
              rows={visibleExceptions.map((exception) => {
                const action = getScheduleExceptionAction(exception);
                const isCancelled = isCancelledScheduleException(exception);
                const mutedClass = isCancelled && exceptionFilter === "all" ? "dsv2-ew-muted-row" : undefined;
                return [
                  <strong key="type" className={mutedClass}>{t(exceptionTypeLabel(exception.exceptionType))}</strong>,
                  <span key="range" className={mutedClass}>{exception.dateFrom} - {exception.dateTo}</span>,
                  <span key="window" className={mutedClass}>{exception.exceptionType === "off" ? t("راحة") : formatWindow(exception, language)}</span>,
                  <WorkspaceStatusBadgeV2 key="status" tone={isCancelled ? "danger" : "success"}>{t(statusLabel(exception.status))}</WorkspaceStatusBadgeV2>,
                  action.kind === "restore"
                    ? <button key="restore" type="button" className="dsv2-btn dsv2-btn--secondary dsv2-btn--sm" onClick={() => void restoreException(exception)} disabled={!canManage || saving}>{t(action.label)}</button>
                    : <button key="cancel" type="button" className="dsv2-btn dsv2-btn--danger dsv2-btn--sm" onClick={() => void cancelException(exception)} disabled={!canManage || saving}>{t(action.label)}</button>,
                ];
              })}
              emptyText={t("لا توجد استثناءات شفت لهذه الموظفة.")}
            />
          </WorkspaceCardV2>}
        </div>
      </details>

      <WorkspaceHelpDrawerV2
        open={Boolean(helpTopic)}
        topic={helpTopic}
        onClose={() => setHelpTopic(null)}
      />
    </div>
  );
}
