package store

import (
	"testing"
	"time"
)

func strPtr(s string) *string { return &s }

func TestDeriveMSIPurchaseProgress(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name             string
		purchase         MSIPurchase
		installmentDates []string
		asOf             string
		wantPaid         int
		wantNext         *string
		wantStatus       string
	}{
		{
			name: "all installments in the future",
			purchase: MSIPurchase{
				InstallmentCount:    3,
				InstallmentsPaid:    0,
				StartDate:           "2027-01-16",
				NextInstallmentDate: strPtr("2027-01-16"),
				Status:              "active",
			},
			installmentDates: []string{"2027-01-16", "2027-02-16", "2027-03-16"},
			asOf:             "2026-12-08",
			wantPaid:         0,
			wantNext:         strPtr("2027-01-16"),
			wantStatus:       "active",
		},
		{
			name: "installment due on asOf counts as paid",
			purchase: MSIPurchase{
				InstallmentCount:    3,
				InstallmentsPaid:    0,
				StartDate:           "2026-12-08",
				NextInstallmentDate: strPtr("2026-12-08"),
				Status:              "active",
			},
			installmentDates: []string{"2026-12-08", "2027-01-08", "2027-02-08"},
			asOf:             "2026-12-08",
			wantPaid:         1,
			wantNext:         strPtr("2027-01-08"),
			wantStatus:       "active",
		},
		{
			name: "partially paid across months advances nextInstallmentDate",
			purchase: MSIPurchase{
				InstallmentCount:    6,
				InstallmentsPaid:    0,
				StartDate:           "2026-09-16",
				NextInstallmentDate: strPtr("2026-09-16"),
				Status:              "active",
			},
			installmentDates: []string{"2026-11-16", "2026-09-16", "2027-02-16", "2026-12-16", "2026-10-16", "2027-01-16"},
			asOf:             "2026-12-08",
			wantPaid:         3,
			wantNext:         strPtr("2026-12-16"),
			wantStatus:       "active",
		},
		{
			name: "all installments past marks purchase completed with nil next date",
			purchase: MSIPurchase{
				InstallmentCount:    3,
				InstallmentsPaid:    0,
				StartDate:           "2026-08-16",
				NextInstallmentDate: strPtr("2026-08-16"),
				Status:              "active",
			},
			installmentDates: []string{"2026-08-16", "2026-09-16", "2026-10-16"},
			asOf:             "2026-12-08",
			wantPaid:         3,
			wantNext:         nil,
			wantStatus:       "completed",
		},
		{
			name: "derivation overrides higher stored installmentsPaid when linked transactions exist",
			purchase: MSIPurchase{
				InstallmentCount:    3,
				InstallmentsPaid:    2,
				StartDate:           "2026-11-09",
				NextInstallmentDate: strPtr("2027-01-09"),
				Status:              "active",
			},
			installmentDates: []string{"2026-11-09", "2026-12-09", "2027-01-09"},
			asOf:             "2026-12-08",
			wantPaid:         1,
			wantNext:         strPtr("2026-12-09"),
			wantStatus:       "active",
		},
		{
			name: "legacy purchase without linked transactions preserves stored progress",
			purchase: MSIPurchase{
				InstallmentCount:    12,
				InstallmentsPaid:    3,
				StartDate:           "2026-01-01",
				NextInstallmentDate: strPtr("2026-04-01"),
				Status:              "active",
			},
			installmentDates: nil,
			asOf:             "2026-12-08",
			wantPaid:         3,
			wantNext:         strPtr("2026-04-01"),
			wantStatus:       "active",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			got := DeriveMSIPurchaseProgress(tc.purchase, tc.installmentDates, tc.asOf)
			if got.InstallmentsPaid != tc.wantPaid {
				t.Fatalf("InstallmentsPaid = %d, want %d", got.InstallmentsPaid, tc.wantPaid)
			}
			if got.Status != tc.wantStatus {
				t.Fatalf("Status = %q, want %q", got.Status, tc.wantStatus)
			}
			if !equalOptionalString(got.NextInstallmentDate, tc.wantNext) {
				t.Fatalf("NextInstallmentDate = %v, want %v", got.NextInstallmentDate, tc.wantNext)
			}
		})
	}
}

func TestSortMSIPurchasesOrdersActiveByNextDateThenCompleted(t *testing.T) {
	t.Parallel()
	items := []MSIPurchase{
		{ID: "done-1", Status: "completed", StartDate: "2026-08-01"},
		{ID: "active-late", Status: "active", StartDate: "2026-09-20", NextInstallmentDate: strPtr("2026-12-20")},
		{ID: "active-soon", Status: "active", StartDate: "2026-09-10", NextInstallmentDate: strPtr("2026-12-10")},
		{ID: "active-nil", Status: "active", StartDate: "2026-09-01"},
	}

	sortMSIPurchases(items)

	got := []string{items[0].ID, items[1].ID, items[2].ID, items[3].ID}
	want := []string{"active-soon", "active-late", "active-nil", "done-1"}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("order = %v, want %v", got, want)
		}
	}
}

func TestMSIPurchaseRepositoryCurrentDateUsesMexicoCity(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name string
		now  time.Time
		want string
	}{
		{"evening in CDMX is still the previous day", time.Date(2026, 2, 28, 1, 0, 0, 0, time.UTC), "2026-02-27"},
		{"midday matches the UTC date", time.Date(2026, 2, 28, 18, 0, 0, 0, time.UTC), "2026-02-28"},
		{"right after CDMX midnight", time.Date(2026, 2, 28, 6, 0, 0, 0, time.UTC), "2026-02-28"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			repo := (&MSIPurchaseRepository{}).WithNow(func() time.Time { return tc.now })
			if got := repo.currentDate(); got != tc.want {
				t.Fatalf("currentDate() = %q, want %q", got, tc.want)
			}
		})
	}
}
