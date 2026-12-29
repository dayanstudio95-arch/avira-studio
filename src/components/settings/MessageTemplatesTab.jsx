import React, { useState, useEffect } from "react";
import { DEFAULT_WORK_ORDER_NOTE } from "@/lib/workOrder";
import { MOVE_TEMPLATE_KEY, DEFAULT_MOVE_TEMPLATE } from "@/lib/crewMove";
import { REVIEW_REMINDER_TEMPLATE_KEY, DEFAULT_REVIEW_REMINDER, PURCHASE_REMINDER_TEMPLATE_KEY, DEFAULT_PURCHASE_REMINDER } from "@/lib/albumPrintDetails";
import { CONFIRM_TEMPLATE_KEY, DEFAULT_CONFIRM_TEMPLATE, INVOICE_AFTER_KEY, DEFAULT_INVOICE_AFTER, INVOICE_BEFORE_KEY, DEFAULT_INVOICE_BEFORE } from "@/lib/staffPaymentMessages";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Save, MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { DEFAULT_FILM_FIX_TEMPLATE, DEFAULT_FILM_TEMPLATE, FILM_FIX_TEMPLATE_KEY, FILM_TEMPLATE_KEY } from "@/lib/videoEditing";
import { DEFAULT_GALLERY_LINK_TEMPLATE, DEFAULT_GALLERY_SHORT_TEMPLATE } from "@/lib/galleryLinkMessage";

const TEMPLATES = [
  {
    key: "template_contract",
    label: "שליחת חוזה",
    description: "ההודעה שתישלח כשלוחצים על 'שלח חוזה בוואטסאפ'",
    defaultValue: `שלום {{names}},

קישור לחוזה שלכם לחתימה:
{{contract_link}}

נשמח שתחתמו בהקדם 🙏`,
    variables: ["{{names}}", "{{event_date}}", "{{venue}}", "{{contract_link}}"],
  },
  {
    key: "template_questionnaire",
    label: "שאלון הפקה",
    description: "ההודעה שתישלח כשלוחצים על 'שלח שאלון בוואטסאפ'",
    defaultValue: `שלום {{names}},

נשמח אם תמלאו את השאלון הקצר לפני האירוע:
{{questionnaire_link}}

תודה! 📸`,
    variables: ["{{names}}", "{{event_date}}", "{{questionnaire_link}}"],
  },
  {
    key: "template_reminder",
    label: "תזכורת אירוע",
    description: "תבנית לתזכורת לפני האירוע",
    defaultValue: `שלום {{names}},

רצינו להזכיר שהאירוע שלכם מתקיים ב-{{event_date}}.
אנחנו מצפים לראותכם! 🎉`,
    variables: ["{{names}}", "{{event_date}}"],
  },
  {
    key: "template_lead_followup",
    label: "תזכורת פולו-אפ (חוזה לא נחתם)",
    description: "ההודעה שנשלחת מדף הלידים בכפתור 'שלח תזכורת ללידים בפולו-אפ' — ללידים ששלחתם להם חוזה ועדיין לא חתמו",
    defaultValue: `היי {{names}} 😊
רצינו לבדוק שקיבלתם את קישור החוזה ולוודא שהכל בסדר מצידכם.
נשמח שתחתמו בהקדם כדי לשריין את התאריך:
{{contract_link}}

זמינים לכל שאלה! 📸`,
    variables: ["{{names}}", "{{event_date}}", "{{contract_link}}"],
  },
  {
    key: "template_payment_request",
    label: "דרישת תשלום — עוסק מורשה",
    description: "ההודעה של 'שלח דרישת תשלום' כשבוחרים עוסק מורשה — כאן פרטי הבנק של המורשה",
    defaultValue: `היי {{names}}, מזל טוב! 🥂 \nנשארה יתרה לתשלום על סך {{balance}} ש"ח.\nניתן לשלם כאן: {{payment_link}}`,
    variables: ["{{names}}", "{{balance}}", "{{payment_link}}"],
  },
  {
    // 2026-10-14: the studio is also a חברה בע״מ; some couples pay the company.
    key: "template_payment_request_company",
    label: "דרישת תשלום — חברה בע״מ",
    description: "ההודעה של 'שלח דרישת תשלום' כשבוחרים חברה בע״מ — כאן פרטי הבנק של החברה",
    defaultValue: `היי {{names}}, מזל טוב! 🥂\nנשארה יתרה לתשלום על סך {{balance}} ש"ח.\n\nפרטים להעברה בנקאית (חברה בע״מ):\nשם החברה: \nבנק: \nסניף: \nמספר חשבון: `,
    variables: ["{{names}}", "{{balance}}"],
  },
  {
    // 2026-10-21: printed on every הזמנת עבודה (Morning order) — the subcontractor clause.
    key: "template_work_order_note",
    label: "הזמנת עבודה — סעיף ספק (קבלן משנה)",
    description: "הטקסט שמודפס בהערות של כל הזמנת עבודה ב-Morning. מומלץ לאשר את הניסוח מול רואה החשבון.",
    defaultValue: DEFAULT_WORK_ORDER_NOTE,
    variables: [],
  },
  {
    key: "template_album_graphic",
    label: "שליחה לגרפיקאית (סקיצת אלבום)",
    description: "ההודעה שתישלח לגרפיקאית כשלוחצים על 'גרפיקה' בסטטוס עבודה",
    defaultValue: `היי, מצורף לינק לאירוע של {{names}} שהתקיים ב-{{event_date}} באולם {{venue}}.\nנשמח לקבל סקיצה לאלבום 🙏\nטלפון הזוג: {{couple_phone}}\nלינק לחומרים: {{album_sketch_link}}`,
    variables: ["{{names}}", "{{event_date}}", "{{venue}}", "{{couple_phone}}", "{{album_sketch_link}}"],
  },
  {
    key: "template_album_couple",
    label: "שליחת סקיצת אלבום לזוג",
    description: "ההודעה שתישלח לזוג כשלוחצים על 'זוג' (אלבום) בסטטוס עבודה",
    defaultValue: `שלום {{names}} 😊\nמוכנה הסקיצה לאלבום שלכם!\nלצפייה: {{album_sketch_link}}\nנשמח לשמוע מה דעתכם 📀`,
    variables: ["{{names}}", "{{event_date}}", "{{album_sketch_link}}"],
  },
  {
    key: "template_album_portal_link",
    label: "שליחת קישור לבדיקת אלבום (הזמנת אלבום)",
    description: "ההודעה שתישלח לזוג כשלוחצים על 'שלח לזוג' בכרטיס 'קישור לזוג' בעמוד פרטי הזמנת אלבום. תבנית זו נפרדת מ'שליחת סקיצת אלבום לזוג' הישנה למעלה — זו שייכת למודול הזמנות האלבום החדש (album_orders).",
    defaultValue: `שלום {{names}} 😊\nהכנו עבורכם תצוגה מקדימה של האלבום לצפייה ואישור 💛\n{{link}}`,
    variables: ["{{names}}", "{{link}}"],
  },
  {
    key: "template_raw_link",
    label: "שליחת חומר גלם לעורך",
    description: "ההודעה שתישלח לעורך/ת כשלוחצים על 'שלח לעריכה' בסטטוס עבודה",
    defaultValue: `היי {{editor_name}}, מצורף לינק לחומר הגלם של {{names}} מתאריך {{event_date}} באולם {{venue}}.\nטלפון הזוג: {{couple_phone}}\nלינק לחומרים: {{raw_link}}`,
    variables: ["{{editor_name}}", "{{names}}", "{{event_date}}", "{{venue}}", "{{couple_phone}}", "{{raw_link}}"],
  },
  {
    key: "template_final_link",
    label: "שליחת סרטון/תמונות סופי לזוג",
    description: "ההודעה שתישלח לזוג כשלוחצים על 'שלח לזוג' (חומר סופי) בסטטוס עבודה",
    defaultValue: `שלום {{names}} 😊\nתאריך האירוע: {{event_date}}\nלצפייה: {{final_link}}\nמדריך לבחירת תמונות והזמנת אלבום: {{album_guide_link}}`,
    variables: ["{{names}}", "{{event_date}}", "{{venue}}", "{{final_link}}", "{{album_guide_link}}"],
  },
  {
    key: "template_invoice_message",
    label: "שליחת חשבונית",
    description: "נוסח מוכן להודעת וואטסאפ עם קישור לחשבונית שהופקה (לשימוש ידני — הדביקו/שלחו בעצמכם, אין עדיין כפתור שליחה אוטומטי)",
    defaultValue: `היי {{names}}! ✅\nמצורפת החשבונית עבור התשלום שהתקבל:\n{{invoice_link}}\nתודה רבה!`,
    variables: ["{{names}}", "{{invoice_link}}"],
  },
  {
    key: "template_schedule_summer",
    label: "לוז קיץ",
    description: "ההודעה שתישלח כשלוחצים על כפתור 'לוז קיץ' בכרטיס הליד/אירוע",
    defaultValue: `שלום {{names}} 😊\n\nהנה הלוז המשוער ליום האירוע ({{event_date}}):\n\n[הכניסו כאן את פרטי הלוז]`,
    variables: ["{{names}}", "{{event_date}}", "{{venue}}"],
  },
  {
    key: "template_schedule_winter",
    label: "לוז חורף",
    description: "ההודעה שתישלח כשלוחצים על כפתור 'לוז חורף' בכרטיס הליד/אירוע",
    defaultValue: `שלום {{names}} 😊\n\nהנה הלוז המשוער ליום האירוע ({{event_date}}):\n\n[הכניסו כאן את פרטי הלוז]`,
    variables: ["{{names}}", "{{event_date}}", "{{venue}}"],
  },
  {
    key: "template_schedule_friday",
    label: "לוז שישי",
    description: "ההודעה שתישלח כשלוחצים על כפתור 'לוז שישי' בכרטיס הליד/אירוע",
    defaultValue: `שלום {{names}} 😊\n\nהנה הלוז המשוער ליום האירוע ({{event_date}}):\n\n[הכניסו כאן את פרטי הלוז]`,
    variables: ["{{names}}", "{{event_date}}", "{{venue}}"],
  },
  {
    key: "template_signed_contract",
    label: "שליחת חוזה חתום",
    description: "הכיתוב שמצורף לקובץ ה-PDF של החוזה החתום כשלוחצים על 'שלח לזוג' בכרטיס הליד/אירוע. אם התבנית ריקה נשלח נוסח ברירת המחדל.",
    defaultValue: `שלום {{names}} 😊\nמצורף החוזה החתום שלכם.\nתודה שבחרתם בנו!`,
    variables: ["{{names}}", "{{event_date}}"],
  },
  {
    key: "template_questionnaire_reminder",
    label: "תזכורת למילוי שאלון הפקה",
    description: "ההודעה שנשלחת ע\"י supabase/functions/send-questionnaire-reminders לזוגות עם אירוע מתקרב שעדיין לא מילאו שאלון — היתה קודם ניתנת לעריכה רק דרך מסך אוטומציות-צוות המנוטרל בהגדרות; זהו כעת המקום היחיד לעריכתה. שימו לב: תבנית זו משתמשת בתחביר $משתנה (לא {{משתנה}}) כי כך הפונקציה בשרת מחליפה את המשתנים בפועל.",
    defaultValue: `היי $couple_names, החודש שלכם כבר כמעט כאן! 🎊 נשמח אם תמלאו את השאלון: $questionnaire_link`,
    variables: ["$couple_names", "$questionnaire_link", "$event_date", "$venue"],
  },
  {
    key: "template_staff_availability_check",
    label: "בדיקת זמינות צלם/וידאוגרף",
    description: "ההודעה שתישלח לאנשי צוות כשלוחצים על 'זמינות צלם' בכרטיס הליד ובוחרים אנשי צוות לבדיקת זמינות",
    defaultValue: `היי! רציתי לבדוק זמינות שלך בתור {{role}} בתאריך {{event_date}} באולם {{venue}} ({{names}}).
תוכל/י לאשר האם את/ה פנוי/ה?`,
    variables: ["{{role}}", "{{event_date}}", "{{venue}}", "{{names}}"],
  },
  {
    key: "template_staff_replacement_check",
    label: "מצא מחליף — צלם ביטל",
    description: "ההודעה שנשלחת לכל מי שבתפקיד כשלוחצים '🔁 מצא מחליף' על אירוע (מהפאנל של האירוע או מרשימת השיבוץ). אם לא נשמרה — נשלחת תבנית בדיקת הזמינות הרגילה.",
    defaultValue: `היי! 🔁 התפנה לנו מקום ל{{role}} בתאריך {{event_date}} באולם {{venue}} ({{names}}).
פנוי/ה? אשמח לתשובה מהירה בקישור.`,
    variables: ["{{role}}", "{{event_date}}", "{{venue}}", "{{names}}"],
  },
  {
    key: "template_staff_booking",
    label: "הודעת שיבוץ לצוות",
    description: "ההודעה שמוצעת לשליחה לאיש צוות מיד אחרי ששיבצת אותו מפיל הזמינות (\"פנוי\") בכרטיס הליד/אירוע. שורה שהמשתנה שלה ריק (למשל אין מקום התארגנות) לא תופיע.",
    defaultValue: `היי {{name}} 👋\nשובצת כ{{role}} באירוע של {{names}}\n📅 {{event_date}}\n📍 {{venue}}\n💄 התארגנות: {{prep_location}}\n🕐 קבלת פנים: {{checkin_time}}\n💍 חופה: {{chuppah_time}}\nתאשר/י ב-👍 בבקשה`,
    variables: ["{{name}}", "{{role}}", "{{names}}", "{{event_date}}", "{{venue}}", "{{prep_location}}", "{{checkin_time}}", "{{chuppah_time}}"],
  },
  {
    key: MOVE_TEMPLATE_KEY,
    label: "הודעת העברה בין אירועים",
    description: "ההודעה שמוצעת לשליחה לאיש צוות אחרי שהעברת אותו מאירוע אחר באותו יום (\"באותו יום\" ← לחיצה על השם). בהחלפה — גם למי שעבר במקומו. שורה שהמשתנה שלה ריק לא תופיע.",
    defaultValue: DEFAULT_MOVE_TEMPLATE,
    variables: ["{{name}}", "{{role}}", "{{names}}", "{{from_names}}", "{{from_role}}", "{{event_date}}", "{{venue}}", "{{prep_location}}", "{{checkin_time}}", "{{chuppah_time}}"],
  },
  {
    key: REVIEW_REMINDER_TEMPLATE_KEY,
    label: "תזכורת לבדיקת סקיצה (אלבום)",
    description: "ההודעה מהכפתור \"תזכורת\" ליד \"בבדיקת הזוג\" בהזמנות אלבומים. {{link}} מוחלף בקישור לזוג (הקיים אם הוא שמור בדפדפן, אחרת קישור חדש).",
    defaultValue: DEFAULT_REVIEW_REMINDER,
    variables: ["{{names}}", "{{link}}"],
  },
  {
    key: PURCHASE_REMINDER_TEMPLATE_KEY,
    label: "תזכורת להשלמת ההזמנה (אלבום)",
    description: "ההודעה מהכפתור \"תזכורת\" ליד \"אושר\" בהזמנות אלבומים — הזוג אישר את הסקיצה ועוד לא בחר כריכה ומשלוח ולא שילם. {{link}} מוחלף בקישור לזוג.",
    defaultValue: DEFAULT_PURCHASE_REMINDER,
    variables: ["{{names}}", "{{link}}"],
  },
  {
    // Mirrors DEFAULT_PIXIESET_DONE_TEMPLATE in supabase/functions/_shared/pixiesetFavorites.ts
    key: "template_pixieset_done",
    label: "זוג סיים לבחור תמונות (פיקסיסט)",
    description: "ההודעה לקבוצת האלבומים כשזוג לוחץ \"שלח לצלם\" על המועדפים בפיקסיסט (הגדרות ← חיבורים ← פיקסיסט). שורה שהמשתנה שלה ריק לא תופיע — למשל אין תאריך כשהאירוע לא נמצא.",
    defaultValue: `✅ {{names}} סיימו לבחור תמונות בפיקסיסט\n📅 חתונה: {{event_date}}\n💬 {{message}}\n🔗 המועדפים: {{link}}`,
    variables: ["{{names}}", "{{event_date}}", "{{message}}", "{{link}}"],
  },
  {
    // Mirrors DEFAULT_FILM_TEMPLATE in supabase/functions/_shared/editorPortal.ts (and src/lib/videoEditing.js)
    key: FILM_TEMPLATE_KEY,
    label: "שליחת הסרט לזוג (עריכת וידאו)",
    description: "ההודעה מהכפתור \"שלח לזוג\" בעריכת וידאו — הסרט שהעורך הדביק בדף שלו. ברירת המחדל היא המלל שהעורך שלח עם כל סרט. {{link}} = הלינק של הסרט. שורה שהמשתנה שלה ריק לא תופיע.",
    defaultValue: DEFAULT_FILM_TEMPLATE,
    variables: ["{{link}}", "{{names}}", "{{event_date}}", "{{venue}}"],
  },
  {
    // Mirrors DEFAULT_FILM_FIX_TEMPLATE in supabase/functions/_shared/editorPortal.ts (and src/lib/videoEditing.js)
    key: FILM_FIX_TEMPLATE_KEY,
    label: "שליחת סרט מתוקן לזוג (עריכת וידאו)",
    description: "ההודעה מהכפתור \"שלח לזוג את התיקון\" בעריכת וידאו — אחרי שהעורך סימן \"עשיתי תיקונים\". {{link}} = הקישור לסרט המתוקן (אותו קישור או חדש). אפשר לערוך גם מהכפתור \"המלל לזוג\" בעריכת וידאו.",
    defaultValue: DEFAULT_FILM_FIX_TEMPLATE,
    variables: ["{{link}}", "{{names}}", "{{event_date}}", "{{venue}}"],
  },
  {
    // Mirrors DEFAULT_GALLERY_LINK_TEMPLATE in supabase/functions/_shared/galleryLinkMessage.ts (src/lib/galleryLinkMessage.js)
    key: "template_gallery_link",
    label: "שליחת הגלריה לזוג (הגלריה שלנו)",
    description: "ההודעה מהכפתור \"שלח לזוג\" בגלריות. {{link}} = הקישור של הזוג לגלריה, {{expires}} = היום שבו הגלריה נסגרת. שורה שהמשתנה שלה ריק לא תופיע. (\"→ זוג\" בסטטוס עבודה ממשיך לשלוח את \"לינק סופי\".) אפשר לערוך גם מהכפתור \"המלל לזוג\" בדף הגלריות.",
    defaultValue: DEFAULT_GALLERY_LINK_TEMPLATE,
    variables: ["{{names}}", "{{link}}", "{{expires}}", "{{event_date}}", "{{venue}}", "{{album_guide_link}}"],
  },
  {
    key: "template_gallery_link_short",
    label: "שליחת גלריה בלי אירוע — נוסח קצר (לא חתונה)",
    description: "ההודעה שמוצגת לעריכה ולאישור ב\"שלח לזוג\" בגלריה שאין לה אירוע במערכת (ברית, יום הולדת). שורה שהמשתנה שלה ריק לא תופיע.",
    defaultValue: DEFAULT_GALLERY_SHORT_TEMPLATE,
    variables: ["{{names}}", "{{link}}", "{{expires}}", "{{event_date}}", "{{venue}}", "{{album_guide_link}}"],
  },
  {
    // Mirrors DEFAULT_REMINDER_TEMPLATE in supabase/functions/_shared/staffInvoices.ts and src/lib/staffInvoices.js
    key: "template_staff_invoice_reminder",
    label: "תזכורת לאיש צוות לשלוח חשבונית",
    description: "נשלחת לבד לאיש צוות שלא שלח חשבונית / קבלה, 3 ו-7 ימים אחרי ההעברה (ימים א׳–ה׳, 10:00–18:00), וגם מהכפתור \"תזכורת עכשיו\" במסך חשבוניות מהצוות. {date} = יום ההעברה, {amount} = הסכום.",
    defaultValue: `היי {staff_name}, תזכורת קטנה 🙏\nעדיין לא קיבלתי חשבונית / קבלה על ההעברה מ-{date} על סך {amount} ₪.\nאפשר לשלוח לי כאן בוואטסאפ? תודה!`,
    variables: ["{staff_name}", "{date}", "{amount}"],
  },
  {
    // Mirrors DEFAULT_PHOTOGRAPHER_PAGE_MESSAGE in src/components/chat/SendPhotographerPageButton.jsx
    key: "template_photographer_page",
    label: "שליחת דף צלם לזוג",
    description: "ההודעה מהכפתור \"שליחת דף צלם\" בצ'אט (הדפים עצמם: גלריות ← דפי צלמים). {{photographer}} = השם בדף, {{link}} = הקישור לדף. לפני השליחה אפשר לערוך.",
    defaultValue: `היי {{names}} 😊\nכמו שביקשתם, הנה הדף של {{photographer}} — חתונות שצילמנו והמלצות של זוגות:\n{{link}}\nנשמח לשמוע מה דעתכם! אווירה סטודיו`,
    variables: ["{{names}}", "{{photographer}}", "{{link}}"],
  },
  {
    // Mirrors DEFAULT_GALLERY_CHOICE_TEMPLATE in supabase/functions/_shared/galleryChoice.ts
    key: "template_gallery_choice_group",
    label: "זוג סיים לבחור תמונות לאלבום (בגלריה שלנו)",
    description: "ההודעה לקבוצת האלבומים כשהזוג לוחץ \"סיימנו לבחור\" בגלריה, וגם מהכפתור \"שליחה לקבוצת אלבומים\" בחלון הבחירה. {{link}} = הדף שבו רואים ומורידים את התמונות שבחרו. שורה שהמשתנה שלה ריק לא תופיע — למשל אין טלפון כשהגלריה לא מקושרת לאירוע.",
    defaultValue: `✅ {{names}} סיימו לבחור תמונות לאלבום\n📅 חתונה: {{event_date}}\n📍 {{venue}}\n📞 {{phone}}\n🖼️ נבחרו {{count}} תמונות\n🔗 להורדה: {{link}}`,
    variables: ["{{names}}", "{{event_date}}", "{{venue}}", "{{phone}}", "{{count}}", "{{link}}"],
  },
  // The next four mirror DEFAULT_ALBUM_GROUP_TEMPLATES in supabase/functions/_shared/albumGroupNotify.ts
  {
    key: "template_album_revision_group",
    label: "הזוג ביקש תיקון בסקיצה (לקבוצת האלבומים)",
    description: "ההודעה לקבוצת האלבומים כשהזוג שולח סבב בדיקה עם בקשות תיקון. {{spreads}} = מספרי הכפולות שסומנו. שורה שהמשתנה שלה ריק לא תופיע.",
    defaultValue: `✏️ {{names}} ביקשו תיקונים בסקיצת האלבום\n📅 חתונה: {{event_date}}\n🔁 סבב {{round}} · {{count}} כפולות לתיקון: {{spreads}}`,
    variables: ["{{names}}", "{{event_date}}", "{{round}}", "{{count}}", "{{spreads}}"],
  },
  {
    key: "template_album_payment_group",
    label: "הזוג סיים לבחור — ממתין לתשלום (לקבוצת האלבומים)",
    description: "ההודעה לקבוצת האלבומים כשהזוג מסיים לבחור מוצר, כריכה ומשלוח וההזמנה עוברת ל\"ממתין לתשלום\" (פעם אחת). שורה שהמשתנה שלה ריק לא תופיע — למשל בלי תוספות.",
    defaultValue: `💳 {{names}} סיימו לבחור — ממתין לתשלום\n📅 חתונה: {{event_date}}\n📖 {{product}} · כריכה: {{cover}}\n➕ {{addons}}\n💰 סה"כ לתשלום: ₪{{total}}`,
    variables: ["{{names}}", "{{event_date}}", "{{product}}", "{{cover}}", "{{addons}}", "{{total}}"],
  },
  {
    key: "template_album_transfer_group",
    label: "הזוג העלה אישור העברה (לקבוצת האלבומים)",
    description: "ההודעה לקבוצת האלבומים כשהזוג מעלה אסמכתת העברה בנקאית בפורטל האלבום.",
    defaultValue: `🏦 {{names}} העלו אישור העברה בנקאית\n📅 חתונה: {{event_date}}\nצריך לבדוק שהכסף נכנס ולסמן "שולם" במערכת`,
    variables: ["{{names}}", "{{event_date}}"],
  },
  {
    key: "template_album_payother_group",
    label: "הזוג מבקש לשלם בביט או במזומן (לקבוצת האלבומים)",
    description: "ההודעה לקבוצת האלבומים כשהזוג בוחר בדף התשלום ביט או מזומן במקום העברה בנקאית. {{method}} = \"בביט\" או \"במזומן\". שורה שהמשתנה שלה ריק לא נשלחת.",
    defaultValue: `💬 {{names}} מבקשים לשלם על האלבום {{method}}\n📅 חתונה: {{event_date}}\n💰 סכום: ₪{{total}}\n📞 {{phone}}\nצריך ליצור איתם קשר, ולסמן "שולם" במערכת כשהכסף מתקבל`,
    variables: ["{{names}}", "{{event_date}}", "{{method}}", "{{total}}", "{{phone}}"],
  },
  {
    key: "template_staff_payment_detail",
    label: "פירוט תשלום לאיש צוות",
    description: "ההודעה שתישלח לאיש/אשת צוות כשלוחצים על כפתור 'שלח פירוט' בדף התשלומים — כוללת רשימת אירועים עם תאריך/מיקום/סכום, ואת הסכום הכולל לתשלום (כולל וללא מע\"מ)",
    defaultValue: `היי {{name}} 😊\nהנה פירוט התשלום שלך:\n{{events_list}}\nסה"כ לתשלום: ₪{{total}} (כולל מע"מ: ₪{{total_with_vat}})`,
    variables: ["{{name}}", "{{events_list}}", "{{total}}", "{{total_with_vat}}"],
  },
  {
    key: CONFIRM_TEMPLATE_KEY,
    label: "אישור תשלום לאיש צוות (\"שילמתי\")",
    description: "נשלחת לאיש הצוות כשמאשרים \"שילמתי\" בדף התשלומים, יחד עם צילום ההעברה. {{total_line}} = \"20,000 ₪ + מע״מ = 23,600 ₪\" (לעוסק פטור בלי מע״מ). {{invoice_request}} = פרטי החשבונית מהתבנית הבאה. לפני השליחה אפשר לערוך.",
    defaultValue: DEFAULT_CONFIRM_TEMPLATE,
    variables: ["{{name}}", "{{events_list}}", "{{total_line}}", "{{invoice_request}}"],
  },
  {
    key: INVOICE_AFTER_KEY,
    label: "פרטים לחשבונית — אחרי תשלום",
    description: "החלק של {{invoice_request}} בהודעת \"שילמתי\": על שם העסק שממנו העברת (הפרטים נשמרים ב\"חשבוניות מהצוות\" ← עוד ← פרטי שני העסקים). {{doc}} = \"חשבונית מס\", או \"קבלה\" לעוסק פטור. {{allocation_line}} מופיע רק מעל 5,000 ₪ לפני מע״מ. שורה שהמשתנה שלה ריק לא תופיע.",
    defaultValue: DEFAULT_INVOICE_AFTER,
    variables: ["{{doc}}", "{{business_name}}", "{{business_id}}", "{{business_email}}", "{{allocation_line}}"],
  },
  {
    key: INVOICE_BEFORE_KEY,
    label: "בקשת חשבונית לפני תשלום (\"שלח פירוט\")",
    description: "נוסף מתחת לפירוט כשמסמנים \"לבקש חשבונית לפני התשלום\" בכפתור \"שלח פירוט\". אותם משתנים כמו בתבנית הקודמת.",
    defaultValue: DEFAULT_INVOICE_BEFORE,
    variables: ["{{doc}}", "{{business_name}}", "{{business_id}}", "{{business_email}}", "{{allocation_line}}"],
  },
];

// D5 (owner's decision, 2026-10-07): these three were saved but nothing ever sends them — the
// event reminder and invoice-message templates have no reader, and the questionnaire reminder
// actually uses the automation's own text. Hidden from the screen; stored values untouched.
const HIDDEN_TEMPLATE_KEYS = new Set(["template_reminder", "template_invoice_message", "template_questionnaire_reminder"]);
const SHOWN_TEMPLATES = TEMPLATES.filter((t) => !HIDDEN_TEMPLATE_KEYS.has(t.key));

export default function MessageTemplatesTab() {
  const [templates, setTemplates] = useState({});
  const [settingIds, setSettingIds] = useState({});
  const [saving, setSaving] = useState({});

  useEffect(() => {
    loadTemplates();
  }, []);

  const loadTemplates = async () => {
    const settings = await base44.entities.AppSetting.list();
    const loaded = {};
    const ids = {};
    TEMPLATES.forEach(t => {
      const found = settings.find(s => s.key === t.key);
      loaded[t.key] = found?.value || t.defaultValue;
      if (found) ids[t.key] = found.id;
    });
    setTemplates(loaded);
    setSettingIds(ids);
  };

  const handleSave = async (key) => {
    setSaving(prev => ({ ...prev, [key]: true }));
    try {
      if (settingIds[key]) {
        await base44.entities.AppSetting.update(settingIds[key], { value: templates[key] });
      } else {
        const created = await base44.entities.AppSetting.create({ key, value: templates[key] });
        setSettingIds(prev => ({ ...prev, [key]: created.id }));
      }
      toast.success("התבנית נשמרה בהצלחה");
    } catch {
      toast.error("שגיאה בשמירה");
    }
    setSaving(prev => ({ ...prev, [key]: false }));
  };

  return (
    <div className="space-y-6" dir="rtl">
      <Card className="bg-blue-900/20 border-blue-700/40">
        <CardContent className="p-4">
          <p className="text-blue-300 text-sm">
            💡 ניתן להשתמש במשתנים בתוך התבניות. המערכת תחליף אותם אוטומטית לפני השליחה:
            <span className="font-mono text-yellow-300 mx-1">{"{{names}}"}</span> שמות הזוג,
            <span className="font-mono text-yellow-300 mx-1">{"{{event_date}}"}</span> תאריך האירוע,
            <span className="font-mono text-yellow-300 mx-1">{"{{contract_link}}"}</span> לינק לחוזה,
            <span className="font-mono text-yellow-300 mx-1">{"{{questionnaire_link}}"}</span> לינק לשאלון,
            <span className="font-mono text-yellow-300 mx-1">{"{{balance}}"}</span> יתרה לתשלום.
          </p>
        </CardContent>
      </Card>

      {SHOWN_TEMPLATES.map(t => (
        <Card key={t.key} className="bg-gray-900/50 border-gray-800">
          <CardHeader className="border-b border-gray-800 pb-4">
            <CardTitle className="text-white flex items-center gap-2">
              <MessageCircle className="w-5 h-5 text-green-400" />
              {t.label}
            </CardTitle>
            <p className="text-gray-400 text-sm mt-1">{t.description}</p>
            <div className="flex gap-2 flex-wrap mt-2">
              {t.variables.map(v => (
                <button
                  key={v}
                  onClick={() => setTemplates(prev => ({ ...prev, [t.key]: (prev[t.key] || "") + v }))}
                  className="font-mono text-xs bg-gray-800 hover:bg-gray-700 text-yellow-300 border border-gray-600 px-2 py-1 rounded"
                >
                  {v}
                </button>
              ))}
            </div>
          </CardHeader>
          <CardContent className="p-4 space-y-3">
            <textarea
              value={templates[t.key] || ""}
              onChange={e => setTemplates(prev => ({ ...prev, [t.key]: e.target.value }))}
              rows={5}
              dir="rtl"
              className="w-full bg-gray-800 border border-gray-700 rounded-lg p-3 text-white text-sm resize-y focus:outline-none focus:border-yellow-400"
            />
            <Button
              onClick={() => handleSave(t.key)}
              disabled={saving[t.key]}
              className="bg-yellow-400 hover:bg-yellow-500 text-gray-900 font-semibold"
            >
              <Save className="w-4 h-4 mr-2" />
              {saving[t.key] ? "שומר..." : "שמור תבנית"}
            </Button>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}