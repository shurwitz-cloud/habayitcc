import { createAdminClient } from '@/lib/supabase/server';

const BUCKET = 'hebrew-adventure-mail-assets';
const MAX_CALENDAR_BYTES = 2 * 1024 * 1024;

export async function getHebrewAdventureCalendar(term: string | null) {
  const match = term?.match(/^([0-9]{4})-([0-9]{4})$/);
  if (!match || Number(match[2]) !== Number(match[1]) + 1) return null;

  // Use only the exact term's file. Never reuse a previous year's calendar.
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    const download = createAdminClient().storage.from(BUCKET)
      .download(`${term}/hebrew-adventure-calendar.jpg`);
    const result = await Promise.race([download, new Promise<null>((resolve) => {
      deadline = setTimeout(() => resolve(null), 5_000);
    })]);
    if (!result || result.error) return null;
    const { data } = result;
    if (data.size < 4 || data.size > MAX_CALENDAR_BYTES) return null;
    const bytes = Buffer.from(await data.arrayBuffer());
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;
    return {
      filename: `Hebrew Adventure Calendar ${term}.jpg`,
      content: bytes.toString('base64'),
      contentType: 'image/jpeg',
    };
  } catch {
    return null;
  } finally {
    if (deadline) clearTimeout(deadline);
  }
}
