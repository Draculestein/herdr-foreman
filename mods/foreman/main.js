// Foreman: one mod, roles by props().role (header, agents, board, changes-head, no-terminal,
// status, spaces, epics, folders, item, handoff, project).
import { View, div } from "gpui-kit";
import { props } from "herdr";
import { Header } from "./header.js";
import { Roster } from "./roster.js";
import { Board } from "./board.js";
import { ChangesHead, NoTerminal } from "./changes-head.js";
import { Status } from "./status.js";
import { SpacePicker } from "./spaces.js";
import { ItemDialog } from "./item.js";
import { Handoff } from "./handoff.js";
import { EpicPicker } from "./epics.js";
import { FolderPicker } from "./folders.js";
import { ProjectDialog } from "./project.js";

const ROLES = {
  header: Header, agents: Roster, board: Board, "changes-head": ChangesHead, "no-terminal": NoTerminal, status: Status,
  spaces: SpacePicker, epics: EpicPicker, folders: FolderPicker, item: ItemDialog, handoff: Handoff, project: ProjectDialog,
};

export default class Foreman extends View {
  init(_props, cx) {
    const Role = ROLES[props()?.role];
    this.role = Role ? new Role() : null;
    this.role?.init?.(cx);
  }

  render(cx) {
    return this.role ? this.role.render(cx) : div().p(8).child(`foreman: unknown role "${props()?.role}"`);
  }
}
