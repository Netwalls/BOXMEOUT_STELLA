import { fireEvent, render, screen } from "@testing-library/react";
import { ProfileAvatar, addressInitials } from "./ProfileAvatar";

const ADDRESS = "GBXQ7S5OKPN3J3CXWBZ6OSLOQHHA5NUNKOKYIDO4ICTRVJQO5JUCQAJE";

describe("ProfileAvatar (F-200)", () => {
  it("shows an address placeholder when no avatar URL is provided", () => {
    render(<ProfileAvatar address={ADDRESS} />);
    const placeholder = screen.getByRole("img", { name: /placeholder avatar for GBXQ…QAJE/i });
    expect(placeholder).toHaveTextContent(addressInitials(ADDRESS));
    expect(placeholder).toHaveStyle({ width: "64px", height: "64px" });
  });

  it("falls back to the placeholder when the image fails to load", () => {
    render(<ProfileAvatar address={ADDRESS} avatarUrl="https://example.com/broken.png" displayName="Ali" />);
    fireEvent.error(screen.getByRole("img", { name: "Avatar for Ali" }));
    const placeholder = screen.getByRole("img", { name: "Placeholder avatar for Ali" });
    expect(placeholder).toHaveStyle({ width: "64px", height: "64px" });
  });

  it("renders a successfully loaded avatar with reserved dimensions", () => {
    render(<ProfileAvatar address={ADDRESS} avatarUrl="https://example.com/ok.png" displayName="Ali" />);
    const img = screen.getByRole("img", { name: "Avatar for Ali" });
    fireEvent.load(img);
    expect(img).toHaveAttribute("width", "64");
    expect(img).toHaveAttribute("height", "64");
    expect(screen.queryByTestId("profile-avatar-placeholder")).not.toBeInTheDocument();
  });
});
