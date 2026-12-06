const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ord = (n) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;

// "every Monday at 09:00", "every day at 07:00", "on the 1st of every month at 08:00".
export function describeSchedule(s = {}) {
  const at = `at ${String(Number(s.hour) || 0).padStart(2, '0')}:00`;
  if (s.every === 'week') return `every ${DAYS[Number(s.day ?? 1)] || 'Monday'} ${at}`;
  if (s.every === 'month') return `on the ${ord(Number(s.day) || 1)} of every month ${at}`;
  return `every day ${at}`;
}
