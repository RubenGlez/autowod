// WODBuster booking-button labels. The click-the-buttons fallback reads
// these strings from the page; the booking API maps its own state codes
// onto the same labels so the rest of AutoWOD stays unchanged.
export type ButtonText =
  | 'Borrar'
  | 'Finalizada'
  | 'Cambiar'
  | 'Entrenar'
  | 'Avisar'
  // Already on the waiting list (the button cancels the alert).
  | 'No avisar';

export type WeekDay =
  | 'monday'
  | 'tuesday'
  | 'wednesday'
  | 'thursday'
  | 'friday'
  | 'saturday'
  | 'sunday';

// One day's setting, already checked: MONDAY=18h30|WOD becomes
// { time: '18:30', className: 'WOD', raw: '18h30|WOD' }.
export interface DayPreference {
  time: string; // HH:MM
  className: string | null;
  raw: string; // what the user typed
}

export type ReservationPreferences = Record<WeekDay, DayPreference | null>;

export type TerminalBookingStatus =
  | 'booked'
  | 'waitlisted'
  | 'finished'
  | 'different-time';

export type BookingState = Record<string, TerminalBookingStatus>;

export interface ReservationResult {
  success: boolean;
  message: string;
  weekDay: string;
  date?: string;
  time?: string;
  state?: ButtonText;
  // Something the user should fix or look at (a class name that isn't on,
  // no class at that time, WODBuster refused…). Shown in the job summary.
  problem?: string;
  // WODBuster asked to try again (calendar updated, reload the page…). Later
  // scheduled runs should try this open day again.
  retry?: boolean;
}
