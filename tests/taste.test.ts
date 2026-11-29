import { describe, expect, it } from "vitest";
import { BAD_LUCK, NO_TASTE, type Taste, cleanRating, cleanTaste, profileFromReply, profilePrompt, rated, ratingLine, ratingOf, tasteSection } from "../shared/taste";

const tea = { name: "Tea house by the pond", like: true, why: ["Quiet", "Nonsense"], kind: "cafe", city: "Porto", cc: "PT", lat: 41.15, lng: -8.61, group: 2, at: "2027-05-01" };

describe("a rating", () => {
  it("keeps what it knows and drops what it doesn't", () => {
    expect(cleanRating(tea)).toEqual({ name: "Tea house by the pond", like: true, why: ["Quiet"], kind: "cafe", city: "Porto", cc: "pt", lat: 41.15, lng: -8.61, group: 2, at: "2027-05-01" });
    expect(cleanRating({ name: "  ", like: true })).toBeNull();
    expect(cleanRating({ name: "Somewhere", like: "yes" })).toBeNull();
    // A reason for liking isn't one for disliking.
    expect(cleanRating({ name: "Somewhere", like: false, why: ["Quiet", "Too crowded"] }, "2027-01-01")).toEqual({ name: "Somewhere", like: false, why: ["Too crowded"], at: "2027-01-01" });
  });
  it("is found again by name, unless that's somewhere else", () => {
    const t = rated(NO_TASTE, tea);
    expect(ratingOf(t, "tea house by the Pond")?.like).toBe(true);
    expect(ratingOf(t, "Tea house by the pond", { lat: 41.151, lng: -8.611 })?.like).toBe(true);
    expect(ratingOf(t, "Tea house by the pond", { lat: 48.1, lng: 11.5 })).toBeUndefined();
  });
  it("rated again replaces the first, and can be taken back", () => {
    let t = rated(rated(NO_TASTE, tea), { ...tea, like: false, why: ["Too crowded"] });
    expect(t.ratings.map((r) => [r.like, r.why])).toEqual([[false, ["Too crowded"]]]);
    t = rated(t, { name: tea.name, like: null, lat: tea.lat, lng: tea.lng });
    expect(t.ratings).toEqual([]);
  });
  it("reads as a line for the model", () => {
    expect(ratingLine(cleanRating(tea)!)).toBe("+ Tea house by the pond (cafe, Porto, PT): Quiet; 2 travelling");
    expect(ratingLine(cleanRating({ name: "Wax museum", like: false })!)).toBe("- Wax museum");
  });
});

describe("the file", () => {
  it("is checked when read: no doubles, nothing unknown", () => {
    const t = cleanTaste({ ratings: [tea, tea, { name: "", like: true }, "x"], profile: " - Likes quiet cafes \r\n", profileAt: "2027-05-02T10:00:00Z", profileFrom: 9, other: 1 });
    expect(t.ratings).toHaveLength(1);
    expect(t).toMatchObject({ profile: "- Likes quiet cafes", profileAt: "2027-05-02", profileFrom: 9 });
    expect(cleanTaste(null)).toEqual({ ratings: [], profile: "" });
  });
});

describe("the profile", () => {
  const t: Taste = { ...NO_TASTE, profile: "- Likes small museums", ratings: [cleanRating(tea)!, cleanRating({ name: "Harbour viewpoint", like: false, why: [BAD_LUCK], city: "Porto" })!] };
  it("is asked for without the places that were bad luck, and with the profile so far", () => {
    const p = profilePrompt(t);
    expect(p).toContain("+ Tea house by the pond");
    expect(p).not.toContain("Harbour viewpoint");
    expect(p).toContain("The ratings (1):");
    expect(p).toContain("The profile so far:\n- Likes small museums");
  });
  it("is the answer's lines only", () => {
    expect(profileFromReply("Here is the profile:\n\n- Likes quiet cafes\n* Prefers small museums\nThat's all.")).toBe("- Likes quiet cafes\n- Prefers small museums");
    expect(profileFromReply("I can't say.")).toBe("");
  });
});

describe("the planner's section", () => {
  const ratings = [cleanRating(tea)!, cleanRating({ name: "Wax museum", like: false, city: "Porto" })!, cleanRating({ name: "Harbour viewpoint", like: false, why: [BAD_LUCK], city: "Porto" })!, cleanRating({ name: "Far away bar", like: false, city: "Tallinn" })!];
  it("says nothing without a profile or rated places near the trip", () => {
    expect(tasteSection(NO_TASTE, { stays: [{ city: "Porto, Portugal" }] })).toBe("");
    expect(tasteSection({ ratings, profile: "" }, { stays: [{ city: "Lyon, France" }] })).toBe("");
  });
  it("gives the profile as a preference, and the rated places of the trip's towns", () => {
    const s = tasteSection({ ratings, profile: "- Likes quiet cafes" }, { stays: [{ city: "Porto, Portugal" }] });
    expect(s).toContain("- Likes quiet cafes");
    expect(s).toContain("a preference, not a rule");
    expect(s).toContain("about one stop in four outside it");
    expect(s).toContain("didn't like them, so don't plan them: Wax museum (Porto).");
    expect(s).toContain("prefer places like them: Tea house by the pond (Porto).");
    expect(s).not.toContain("Harbour viewpoint");
    expect(s).not.toContain("Far away bar");
  });
  it("finds rated places by where they are, when the stay is located", () => {
    const s = tasteSection({ ratings: [cleanRating({ ...tea, city: "" })!], profile: "" }, { stays: [{ city: "Somewhere else", lat: 41.2, lng: -8.6 }] });
    expect(s).toContain("Tea house by the pond");
    expect(s).toContain("(No profile yet");
  });
});
