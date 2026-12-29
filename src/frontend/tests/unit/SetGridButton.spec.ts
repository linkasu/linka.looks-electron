import { flushPromises, shallowMount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { reactive } from "vue";
import { CardType, type Card } from "@/common/interfaces/ConfigFile";
import SetGridButton from "@/frontend/components/SetGridButton.vue";
import { storageService } from "@/frontend/services/card-storage-service";

vi.mock("@/frontend/services/card-storage-service", () => ({
  storageService: { getImage: vi.fn() }
}));

const getImage = vi.mocked(storageService.getImage);

function mountCard() {
  const card = reactive<Card>({
    id: "a",
    cardType: CardType.AudioCard,
    title: "Мама",
    imagePath: "mom.png"
  });
  const wrapper = shallowMount(SetGridButton, { props: { card, file: "set.linka" } });
  return { card, wrapper };
}

describe("SetGridButton picture", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    getImage.mockReset().mockResolvedValue(Buffer.from([1]));
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: vi.fn(() => "blob:picture"), revokeObjectURL: vi.fn() })
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  it("is not read again while the title and sound change", async () => {
    const { card, wrapper } = mountCard();
    await flushPromises();
    card.title = "Мамочка";
    await flushPromises();
    card.audioPath = "mom.mp3";
    await flushPromises();
    await wrapper.setProps({ card: { ...card, title: "Мамуля" } });
    await flushPromises();
    expect(getImage.mock.calls).to.deep.equal([["set.linka", "mom.png"]]);
    wrapper.unmount();
  });

  it("is read again when the picture, the size or the set changes", async () => {
    const { card, wrapper } = mountCard();
    await flushPromises();
    card.imagePath = "dad.png";
    await flushPromises();
    card.width = 2;
    await flushPromises();
    await wrapper.setProps({ file: "other.linka" });
    await flushPromises();
    expect(getImage.mock.calls).to.deep.equal([
      ["set.linka", "mom.png"],
      ["set.linka", "dad.png"],
      ["set.linka", "dad.png"],
      ["other.linka", "dad.png"]
    ]);
    card.cardType = CardType.EmptyCard;
    await flushPromises();
    expect(URL.revokeObjectURL).toHaveBeenCalled();
    expect(getImage.mock.calls).to.have.length(4);
    wrapper.unmount();
  });
});
