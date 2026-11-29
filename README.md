# הבויידעם של הצוות

משחק נדירות יומי לצוות, מראשון עד חמישי. בכל יום מישהו אחר הוא "כוכב היום" (כל אחד פעם בשבוע).
כולם משחקים 6 קטגוריות פופ ישראלי של 30 שניות, ושאר הצוות עונה גם על שאלה אחת על הכוכב/ת.
הכוכב/ת נותן/ת ציון 0 עד 100 לכל תשובה, צובר/ת נקודות מהפופ לטבלה השבועית, אבל לא יכול/ה לזכות באותו יום.
שופט AI בודק את תשובות הפופ. רק התוצאה הראשונה של כל יום נשמרת. בשישי ושבת אין משחק.

## מבנה

- `public/index.html` המשחק עצמו (דף אחד, בלי build).
- `api/state.js` מחזיר את מצב היום: מי שיחק, ציונים, ערעורים, שיפוט וטבלה.
- `api/save.js` שמירה: משחק (רק הראשון ביום), ציון, ערעור, ניקוד יומי.
- `api/judge.js` השופט. קורא ל-Claude בצד השרת, כך שהמפתח לא מגיע לדפדפן.
- `lib/store.js` שמירה ב-Supabase (או Upstash Redis אם Supabase לא מחובר).
- `api/health.js` בדיקה מהירה: למה השרת מחובר.
- `api/migrate.js` העתקה חד־פעמית של התוצאות מ-Upstash ל-Supabase.
- `supabase/schema.sql` הטבלאות של המשחק.

## הגדרה ב-Vercel

1. Add New > Project, לבחור את הריפו `quiz`, ולוחצים Deploy (בלי לשנות הגדרות).
2. מסד נתונים, Supabase:
   - ב-Supabase: SQL Editor > New query, מדביקים את התוכן של `supabase/schema.sql` ולוחצים Run.
   - ב-Vercel > Settings > Environment Variables מוסיפים `SUPABASE_URL` ו-`SUPABASE_SERVICE_ROLE_KEY` (מ-Supabase > Project Settings > API, המפתח הסודי, לא ה-anon). אפשר גם לחבר דרך Vercel > Storage > Supabase, וזה מוסיף אותם לבד.
   - אם קודם השתמשתם ב-Upstash: אחרי ה-Redeploy פותחים פעם אחת `/api/migrate` כדי להעתיק את התוצאות. זה לא דורס ולא מוחק כלום.
3. Settings > Environment Variables: להוסיף `ANTHROPIC_API_KEY` עם מפתח מ-console.anthropic.com.
4. Deployments > שלוש נקודות על האחרון > Redeploy, כדי שההגדרות ייכנסו.
5. פותחים `/api/health` ובודקים שכתוב `"db":"supabase"` ו-`"db_ok":true`.

לא חובה: `ANTHROPIC_MODEL` כדי להחליף את מודל השופט (ברירת מחדל `claude-opus-5-5`).

בלי מסד נתונים אפשר לשחק אבל שום דבר לא נשמר. בלי מפתח API השופט עובר להשוואת כתיב זהה וכל תשובה לא ריקה נחשבת נכונה.

## הרצה מקומית

```
npm install
npm run dev
```

ואז http://localhost:3000. בלי משתני סביבה הנתונים נשמרים בזיכרון עד שעוצרים את השרת.
