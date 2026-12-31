package store_test

import (
	"encoding/json"
	"testing"

	"github.com/aleonsa/budg/backend/internal/store"
)

func TestValidAccountColor(t *testing.T) {
	t.Parallel()
	for _, valid := range []string{"black", "navy", "forest", "plum", "wine"} {
		if !store.ValidAccountColor(valid) {
			t.Errorf("ValidAccountColor(%q) = false, want true", valid)
		}
	}
	for _, invalid := range []string{"", "blue", "purple", "red", "NAVY", "#171717"} {
		if store.ValidAccountColor(invalid) {
			t.Errorf("ValidAccountColor(%q) = true, want false", invalid)
		}
	}
}

func TestValidAccountLast4(t *testing.T) {
	t.Parallel()
	for _, valid := range []string{"", "0000", "4321", "9999"} {
		if !store.ValidAccountLast4(valid) {
			t.Errorf("ValidAccountLast4(%q) = false, want true", valid)
		}
	}
	for _, invalid := range []string{"1", "123", "12345", "12AB", " 123", "1234 "} {
		if store.ValidAccountLast4(invalid) {
			t.Errorf("ValidAccountLast4(%q) = true, want false", invalid)
		}
	}
}

func TestAccountPatchColorAndMetadataPresence(t *testing.T) {
	t.Parallel()

	var omitted store.AccountPatch
	if err := json.Unmarshal([]byte(`{"name":"Renamed"}`), &omitted); err != nil {
		t.Fatalf("unmarshal omitted: %v", err)
	}
	if omitted.Color.Set || omitted.Institution.Set || omitted.Last4.Set {
		t.Fatalf("omitted fields marked Set: color=%+v inst=%+v last4=%+v", omitted.Color, omitted.Institution, omitted.Last4)
	}

	var cleared store.AccountPatch
	if err := json.Unmarshal([]byte(`{"color":null,"institution":null,"last4":""}`), &cleared); err != nil {
		t.Fatalf("unmarshal cleared: %v", err)
	}
	if !cleared.Color.Set || cleared.Color.Value != nil {
		t.Fatalf("color = %+v, want Set=true Value=nil", cleared.Color)
	}
	if !cleared.Institution.Set || cleared.Institution.Value != nil {
		t.Fatalf("institution = %+v, want Set=true Value=nil", cleared.Institution)
	}
	if !cleared.Last4.Set || cleared.Last4.Value == nil || *cleared.Last4.Value != "" {
		t.Fatalf("last4 = %+v, want Set=true Value=\"\"", cleared.Last4)
	}
}
