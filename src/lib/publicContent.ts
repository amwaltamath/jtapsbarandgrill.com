import { getSupabase } from './supabase';
import {
  getCurrentWeekdayET,
  happyHour,
  isHappyHourDayET,
  weeklySpecials,
  type Weekday,
} from '../data/weeklySpecials';

export interface PublicSpecialCard {
  dayLabel: string;
  emoji: string;
  headline: string;
  offer: string;
  extra?: string;
  highlight?: boolean;
  isToday: boolean;
}

export interface PublicGame {
  sport: string;
  league: string;
  matchup: string;
  gameDate: string;
  whenLabel: string;
  kickoffLabel: string;
  tvChannel: string | null;
  notes: string | null;
  importance: number;
}

export interface FeaturedBanner {
  kicker: string;
  matchup: string;
  when: string;
  kickoff: string;
  location?: string;
  offer: string;
  highlightLine?: string;
  primaryCta: { label: string; href: string };
}

interface SpecialRow {
  title: string;
  description: string | null;
  discount_type: string | null;
  discount_amount: number | string | null;
  start_time: string | null;
  end_time: string | null;
  days_of_week: string[] | null;
}

interface GameRow {
  sport: string;
  league: string | null;
  matchup: string;
  game_date: string;
  tv_channel: string | null;
  importance: number | null;
  notes: string | null;
}

const DAY_EMOJI: Record<string, string> = {
  sunday: '🐅',
  monday: '🍗',
  tuesday: '🎤',
  wednesday: '🥙',
  thursday: '🍺',
  friday: '🍟',
  saturday: '🏈',
};

const QUERY_TIMEOUT_MS = 4000;

function withTimeout<T>(promise: PromiseLike<T>, ms = QUERY_TIMEOUT_MS): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('public content query timed out')), ms);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function trimNumber(amount: number | string): string {
  const value = typeof amount === 'number' ? amount : Number(amount);
  if (!Number.isFinite(value)) return String(amount);
  return Number.isInteger(value) ? String(value) : String(value);
}

function formatClock(value: string | null): string {
  if (!value) return '';
  const match = value.match(/^(\d{1,2}):(\d{2})/);
  if (!match) return '';
  const hour = Number(match[1]);
  const minutes = match[2];
  if (!Number.isFinite(hour)) return '';
  const period = hour >= 12 ? 'PM' : 'AM';
  const displayHour = hour % 12 || 12;
  return `${displayHour}:${minutes} ${period}`;
}

function formatTimeRange(start: string | null, end: string | null): string {
  const startLabel = formatClock(start);
  const endLabel = formatClock(end);
  if (startLabel && endLabel) return `${startLabel} – ${endLabel}`;
  return startLabel || endLabel;
}

function emojiForSpecial(title: string, day?: string): string {
  const text = title.toLowerCase();
  if (text.includes('wing')) return '🍗';
  if (text.includes('gyro')) return '🥙';
  if (text.includes('beer') || text.includes('draft') || text.includes('bucket')) return '🍺';
  if (text.includes('bingo')) return '🎵';
  if (text.includes('karaoke')) return '🎤';
  if (day && DAY_EMOJI[day.toLowerCase()]) return DAY_EMOJI[day.toLowerCase()];
  return '🎉';
}

export function offerForSpecial(row: SpecialRow): string {
  const amount = row.discount_amount;
  const hasAmount = amount !== null && amount !== '' && Number(amount) !== 0;
  if (row.discount_type === 'percentage' && hasAmount) return `${trimNumber(amount as number | string)}% off`;
  if (row.discount_type === 'fixed' && hasAmount) return `$${trimNumber(amount as number | string)} off`;
  const description = row.description?.trim();
  return description || row.title;
}

export function mapSpecialRow(row: SpecialRow, today: Weekday = getCurrentWeekdayET()): PublicSpecialCard {
  const days = (row.days_of_week ?? []).map((day) => day.trim()).filter(Boolean);
  const isToday = days.some((day) => day.toLowerCase() === today.toLowerCase());
  const offer = offerForSpecial(row);
  const description = row.description?.trim() || '';
  const timeRange = formatTimeRange(row.start_time, row.end_time);
  const extraParts = [description && description !== offer ? description : '', timeRange].filter(Boolean);

  return {
    dayLabel: days.length > 0 ? days.join(', ') : 'Any day',
    emoji: emojiForSpecial(row.title, days[0]),
    headline: row.title,
    offer,
    extra: extraParts.length > 0 ? extraParts.join(' · ') : undefined,
    highlight: isToday,
    isToday,
  };
}

export function staticSpecialCards(today: Weekday = getCurrentWeekdayET()): PublicSpecialCard[] {
  return weeklySpecials.map((special) => ({
    dayLabel: special.day,
    emoji: special.emoji,
    headline: special.headline,
    offer: special.offer,
    extra: special.extra,
    highlight: special.highlight,
    isToday: special.day === today,
  }));
}

export function formatGameSchedule(iso: string): { whenLabel: string; kickoffLabel: string } {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return { whenLabel: iso, kickoffLabel: '' };
  }
  return {
    whenLabel: date.toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      timeZone: 'America/New_York',
    }),
    kickoffLabel: date.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'America/New_York',
    }),
  };
}

export function mapGameRow(row: GameRow): PublicGame {
  const schedule = formatGameSchedule(row.game_date);
  return {
    sport: row.sport,
    league: row.league?.trim() || '',
    matchup: row.matchup,
    gameDate: row.game_date,
    whenLabel: schedule.whenLabel,
    kickoffLabel: schedule.kickoffLabel,
    tvChannel: row.tv_channel?.trim() || null,
    notes: row.notes?.trim() || null,
    importance: row.importance ?? 3,
  };
}

export function toFeaturedBanner(game: PublicGame): FeaturedBanner {
  const channel = game.tvChannel ? `On ${game.tvChannel}` : '';
  const offer = [channel, game.notes].filter(Boolean).join(' — ') || 'Catch every snap on 50+ HD TVs at JTAPS.';
  const league = game.league ? `${game.sport} · ${game.league}` : game.sport;
  return {
    kicker: league || 'Upcoming at JTAPS',
    matchup: game.matchup,
    when: game.whenLabel,
    kickoff: game.kickoffLabel || 'TBD',
    location: 'JTAPS Bar & Grill',
    offer,
    highlightLine: game.tvChannel ? `📺 ${game.tvChannel}` : '📺 50+ HD TVs',
    primaryCta: { label: 'Weekly specials', href: '/specials' },
  };
}

export async function loadPublicSpecials(): Promise<{ cards: PublicSpecialCard[]; source: 'database' | 'static' }> {
  const fallback = { cards: staticSpecialCards(), source: 'static' as const };
  try {
    const client = getSupabase();
    if (!client) return fallback;
    const { data, error } = await withTimeout(
      client
        .from('specials')
        .select('title, description, discount_type, discount_amount, start_time, end_time, days_of_week')
        .eq('active', true)
        .order('created_at', { ascending: false }),
    );
    if (error || !data?.length) return fallback;
    return { cards: data.map((row) => mapSpecialRow(row)), source: 'database' };
  } catch (error) {
    console.warn('Public specials unavailable, using static specials:', error instanceof Error ? error.message : 'unknown');
    return fallback;
  }
}

export async function loadUpcomingGames(limit = 12): Promise<{ games: PublicGame[]; source: 'database' | 'static' }> {
  const fallback = { games: [] as PublicGame[], source: 'static' as const };
  try {
    const client = getSupabase();
    if (!client) return fallback;
    const { data, error } = await withTimeout(
      client
        .from('game_calendar')
        .select('sport, league, matchup, game_date, tv_channel, importance, notes')
        .gte('game_date', new Date().toISOString())
        .order('game_date', { ascending: true })
        .limit(limit),
    );
    if (error || !data?.length) return fallback;
    return { games: data.map((row) => mapGameRow(row)), source: 'database' };
  } catch (error) {
    console.warn('Public games unavailable, using static featured game:', error instanceof Error ? error.message : 'unknown');
    return fallback;
  }
}

export function specialsJsonLd(cards: PublicSpecialCard[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: 'Weekly Specials at JTAPS Bar and Grill',
    itemListElement: [
      {
        '@type': 'ListItem',
        position: 1,
        name: `Happy Hour (${happyHour.days})`,
        description: `${happyHour.summary}. ${happyHour.offers}`,
      },
      ...cards.map((card, index) => ({
        '@type': 'ListItem',
        position: index + 2,
        name: `${card.dayLabel}: ${card.headline}`,
        description: [card.offer, card.extra].filter(Boolean).join(' '),
      })),
    ],
  };
}

export function gamesJsonLd(games: PublicGame[]) {
  return {
    '@context': 'https://schema.org',
    '@graph': games.map((game) => ({
      '@type': 'SportsEvent',
      name: game.matchup,
      sport: game.sport,
      startDate: game.gameDate,
      eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
      eventStatus: 'https://schema.org/EventScheduled',
      description:
        [game.tvChannel ? `Shown on ${game.tvChannel}` : '', game.notes || ''].filter(Boolean).join(' ') ||
        'Watch at JTAPS Bar and Grill in Cincinnati.',
      location: {
        '@type': 'BarOrPub',
        name: 'JTAPS Bar and Grill',
        address: {
          '@type': 'PostalAddress',
          streetAddress: '6441 Glenway Ave',
          addressLocality: 'Cincinnati',
          addressRegion: 'OH',
          postalCode: '45211',
          addressCountry: 'US',
        },
      },
      organizer: {
        '@type': 'Restaurant',
        name: 'JTAPS Bar and Grill',
        url: 'https://jtapsbarandgrill.com',
      },
    })),
  };
}

export { happyHour, isHappyHourDayET, getCurrentWeekdayET };
