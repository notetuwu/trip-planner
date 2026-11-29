import { describe, expect, it } from "vitest";
import { BAD_LUCK, NO_TASTE, THIS_ONE, type Taste, cleanRating, cleanTaste, markOf, profileFromReply, profilePrompt, rated, ratingLine, ratingOf, tasteSection } from "../shared/taste";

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
  it("one disappointing place says nothing about its kind", () => {
    const castle = cleanRating({ name: "Hilltop castle", like: "ok", why: [THIS_ONE, "Quiet"], kind: "castle", city: "Porto" }, "2027-01-01")!;
    expect(castle.why).toEqual([THIS_ONE]);
    expect(cleanRating({ name: "Hilltop castle", like: false, why: [THIS_ONE] })!.why).toEqual([THIS_ONE]);
    expect(cleanRating({ name: "Hilltop castle", like: true, why: [THIS_ONE] })!.why).toBeUndefined();
    const p = profilePrompt({ ...NO_TASTE, ratings: [castle] });
    expect(p).toContain(`~ Hilltop castle (castle, Porto): ${THIS_ONE}`);
    expect(p).toContain("is about that place alone: draw nothing from it about its kind");
    expect(p).toContain("at least two \"~\" ratings are of that kind");
    // Still not planned again where it is.
    expect(tasteSection({ ...NO_TASTE, ratings: [castle] }, { stays: [{ city: "Porto" }] })).toContain("Hilltop castle (Porto)");
  });
  it("alright is a mark of its own, between liked and not", () => {
    const r = cleanRating({ name: "Clock tower", like: "ok", why: ["Good once, not twice", "The view", "Boring"], city: "Porto" }, "2027-01-01")!;
    expect(r).toEqual({ name: "Clock tower", like: false, ok: true, why: ["Good once, not twice"], city: "Porto", at: "2027-01-01" });
    expect([markOf(r), markOf(cleanRating(tea)!), markOf(cleanRating({ name: "Wax museum", like: false })!)]).toEqual(["ok", "up", "down"]);
    expect(ratingLine(r)).toBe("~ Clock tower (Porto): Good once, not twice");
    // Kept in the file and read again as it was.
    expect(cleanTaste({ ratings: [r] }).ratings[0]).toMatchObject({ like: false, ok: true });
    // Near the trip: not planned again, but not among the ones they didn't like.
    const s = tasteSection({ ...NO_TASTE, ratings: [r] }, { stays: [{ city: "Porto" }] });
    expect(s).toContain("found them alright, but wouldn't seek them out again: don't plan them again unless they ask: Clock tower (Porto).");
    expect(s).not.toContain("didn't like them");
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
  it("reads a list however the model wrote it", () => {
    const want = "- Likes quiet cafes\n- Prefers small museums";
    expect(profileFromReply("1. Likes quiet cafes\n2) Prefers small museums")).toBe(want);
    expect(profileFromReply("<think>\n- they like cafes?\n</think>\n\n• **Likes quiet cafes**\n— Prefers small museums")).toBe(want);
    expect(profileFromReply("```\n- Likes quiet cafes\n- Prefers small museums\n```")).toBe(want);
    expect(profileFromReply('{"profile": ["Likes quiet cafes", "- Prefers small museums"]}')).toBe(want);
    expect(profileFromReply('["Likes quiet cafes", "Prefers small museums"]')).toBe(want);
    expect(profileFromReply('{"profile": "- Likes quiet cafes\\n- Prefers small museums"}')).toBe(want);
    expect(profileFromReply("{not json\n- Likes quiet cafes\n- Prefers small museums")).toBe(want);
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
