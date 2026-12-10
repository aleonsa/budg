package store

import (
	"fmt"
	"time"
	// The runtime image has no zoneinfo; embed it so America/Mexico_City loads.
	_ "time/tzdata"
)

// userLocation is the user's financial calendar time zone: dates roll over at
// local midnight in Mexico City, not UTC midnight.
var userLocation = mustLoadLocation("America/Mexico_City")

func mustLoadLocation(name string) *time.Location {
	loc, err := time.LoadLocation(name)
	if err != nil {
		panic(fmt.Sprintf("load time zone %s: %v", name, err))
	}
	return loc
}

// currentLocalDate returns today's calendar date in America/Mexico_City both as
// a UTC midnight time.Time (matching time.Parse("2006-01-02", ...)) and as a
// YYYY-MM-DD string.
func currentLocalDate(now func() time.Time) (time.Time, string) {
	if now == nil {
		now = time.Now
	}
	local := now().In(userLocation)
	day := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.UTC)
	return day, day.Format("2006-01-02")
}
