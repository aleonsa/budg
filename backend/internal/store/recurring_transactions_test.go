package store

import (
	"testing"
	"time"
)

func TestRecurringOccurrenceDatePreservesOriginalCalendarDay(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name       string
		start      string
		frequency  string
		occurrence int
		want       string
	}{
		{name: "month end February", start: "2025-01-31", frequency: "monthly", occurrence: 1, want: "2025-02-28"},
		{name: "month end recovers", start: "2025-01-31", frequency: "monthly", occurrence: 2, want: "2025-03-31"},
		{name: "leap day clamps", start: "2024-02-29", frequency: "yearly", occurrence: 1, want: "2025-02-28"},
		{name: "leap day recovers", start: "2024-02-29", frequency: "yearly", occurrence: 4, want: "2028-02-29"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			got, err := recurringOccurrenceDate(test.start, test.frequency, test.occurrence)
			if err != nil || got != test.want {
				t.Fatalf("recurringOccurrenceDate() = %q, %v; want %q, nil", got, err, test.want)
			}
		})
	}
}

func TestAlignRecurringScheduleReturnsFirstFutureOccurrence(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name      string
		start     string
		frequency string
		today     string
		wantCount int
		wantDate  string
	}{
		{name: "future start", start: "2026-09-30", frequency: "monthly", today: "2026-08-14", wantCount: 0, wantDate: "2026-09-30"},
		{name: "future date this month", start: "2025-01-31", frequency: "monthly", today: "2026-08-14", wantCount: 19, wantDate: "2026-08-31"},
		{name: "due today advances", start: "2025-01-31", frequency: "monthly", today: "2026-08-31", wantCount: 20, wantDate: "2026-09-30"},
		{name: "annual due today advances", start: "2025-08-14", frequency: "yearly", today: "2026-08-14", wantCount: 2, wantDate: "2027-08-14"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			today, err := time.Parse("2006-01-02", test.today)
			if err != nil {
				t.Fatal(err)
			}
			count, date, err := alignRecurringSchedule(test.start, test.frequency, today, false)
			if err != nil || count != test.wantCount || date != test.wantDate {
				t.Fatalf("alignRecurringSchedule() = %d, %q, %v; want %d, %q, nil", count, date, err, test.wantCount, test.wantDate)
			}
		})
	}
}

func TestAlignRecurringScheduleIncludesTodayOnCreate(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name      string
		start     string
		frequency string
		today     string
		wantCount int
		wantDate  string
	}{
		{name: "future start", start: "2026-09-30", frequency: "monthly", today: "2026-08-14", wantCount: 0, wantDate: "2026-09-30"},
		{name: "start today stays today", start: "2026-08-14", frequency: "monthly", today: "2026-08-14", wantCount: 0, wantDate: "2026-08-14"},
		{name: "past start already passed this month", start: "2025-01-05", frequency: "monthly", today: "2026-08-14", wantCount: 20, wantDate: "2026-09-05"},
		{name: "past start later this month", start: "2025-01-31", frequency: "monthly", today: "2026-08-14", wantCount: 19, wantDate: "2026-08-31"},
		{name: "past start due today stays today", start: "2025-01-31", frequency: "monthly", today: "2026-08-31", wantCount: 19, wantDate: "2026-08-31"},
		{name: "past month-end clamped to today", start: "2025-01-31", frequency: "monthly", today: "2026-02-28", wantCount: 13, wantDate: "2026-02-28"},
		{name: "annual past due today stays today", start: "2025-08-14", frequency: "yearly", today: "2026-08-14", wantCount: 1, wantDate: "2026-08-14"},
		{name: "annual leap day already passed", start: "2024-02-29", frequency: "yearly", today: "2026-03-01", wantCount: 3, wantDate: "2027-02-28"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			today, err := time.Parse("2006-01-02", test.today)
			if err != nil {
				t.Fatal(err)
			}
			count, date, err := alignRecurringSchedule(test.start, test.frequency, today, true)
			if err != nil || count != test.wantCount || date != test.wantDate {
				t.Fatalf("alignRecurringSchedule() = %d, %q, %v; want %d, %q, nil", count, date, err, test.wantCount, test.wantDate)
			}
		})
	}
}

func TestRecurringTransactionRepositoryCurrentDateUsesMexicoCity(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		now  time.Time
		want string
	}{
		{"18:00 CDMX (00:00 UTC) is still the CDMX day", time.Date(2026, 8, 15, 0, 0, 0, 0, time.UTC), "2026-08-14"},
		{"23:59:59 CDMX is still the CDMX day", time.Date(2026, 8, 15, 5, 59, 59, 0, time.UTC), "2026-08-14"},
		{"00:00:00 CDMX rolls over to the next day", time.Date(2026, 8, 15, 6, 0, 0, 0, time.UTC), "2026-08-15"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			repo := (&RecurringTransactionRepository{}).WithNow(func() time.Time { return tc.now })
			day, date := repo.currentDate()
			if date != tc.want || day.Format("2006-01-02") != tc.want {
				t.Fatalf("currentDate() = (%s, %q), want %q", day.Format("2006-01-02"), date, tc.want)
			}
		})
	}
}
