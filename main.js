const { Plugin, ItemView, Modal, Setting, Notice, TFile, TFolder, setIcon } = require('obsidian');

const VIEW = 'folder-sections-view';

const byName = (a, b) => {
  const aDir = a instanceof TFolder, bDir = b instanceof TFolder;
  if (aDir !== bDir) return aDir ? -1 : 1;
  return a.name.localeCompare(b.name, undefined, { numeric: true });
};

// The "Are you sure?" popup for deleting a section
class ConfirmDeleteModal extends Modal {
  constructor(app, name, onYes) {
    super(app);
    this.name = name;
    this.onYes = onYes;
  }
  onOpen() {
    this.titleEl.setText('Delete section?');
    this.contentEl.createEl('p', { text: `Delete "${this.name}"? Your folders and notes will not be deleted.` });
    new Setting(this.contentEl)
      .addButton(b => b.setButtonText('Cancel').onClick(() => this.close()))
      .addButton(b => b.setButtonText('Delete').setWarning().onClick(async () => {
        this.close();
        await this.onYes();
      }));
  }
  onClose() { this.contentEl.empty(); }
}

class SectionModal extends Modal {
  constructor(plugin, section) {
    super(plugin.app);
    this.plugin = plugin;
    this.section = section; // null when making a new one
  }
  onOpen() {
    const { contentEl, section, plugin } = this;
    let name = section ? section.name : '';
    const chosen = new Set(section ? section.folders : []);
    this.titleEl.setText(section ? 'Edit section' : 'New section');

    new Setting(contentEl).setName('Section name')
      .addText(t => t.setValue(name).onChange(v => name = v));

    contentEl.createEl('p', { text: 'Choose the main folders for this section.' });
    for (const folder of plugin.mainFolders()) {
      const other = plugin.data.sections.find(s => s !== section && s.folders.includes(folder.path));
      new Setting(contentEl).setName(folder.name)
        .setDesc(other ? `Now in "${other.name}". Turning this on moves it.` : '')
        .addToggle(t => t.setValue(chosen.has(folder.path))
          .onChange(on => on ? chosen.add(folder.path) : chosen.delete(folder.path)));
    }

    const buttons = new Setting(contentEl);
    if (section) {
      buttons.addButton(b => b.setButtonText('Delete section').setWarning().onClick(async () => {
        const remove = async () => {
          plugin.data.sections = plugin.data.sections.filter(s => s !== section);
          await plugin.saveAndRefresh();
          this.close();
        };
        // Follows Obsidian's "Confirm before deleting files" setting.
        // getConfig is not an official plugin feature, so if it's missing we still ask.
        const ask = this.app.vault.getConfig?.('promptDelete') !== false;
        if (ask) new ConfirmDeleteModal(this.app, section.name, remove).open();
        else await remove();
      }));
    }
    buttons.addButton(b => b.setButtonText('Save section').setCta().onClick(async () => {
      if (!name.trim()) { new Notice('Type a section name first.'); return; }
      // A folder can only be in one section
      for (const s of plugin.data.sections) s.folders = s.folders.filter(p => !chosen.has(p));
      if (section) {
        section.name = name.trim();
        section.folders = [...chosen];
      } else {
        plugin.data.sections.push({ name: name.trim(), folders: [...chosen], closed: false });
      }
      await plugin.saveAndRefresh();
      this.close();
    }));
  }
  onClose() { this.contentEl.empty(); }
}

class SectionsView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.expanded = new Set(); // folders currently expanded
  }
  getViewType() { return VIEW; }
  getDisplayText() { return 'Folder Sections'; }
  getIcon() { return 'folder-tree'; }
  async onOpen() { this.render(); }

  render() {
    const root = this.contentEl;
    const scroll = root.scrollTop;
    root.empty();
    root.addClass('fs-panel');

    const add = root.createEl('button', { text: 'New section', cls: 'fs-new' });
    add.onclick = () => new SectionModal(this.plugin, null).open();

    const used = new Set();
    for (const section of this.plugin.data.sections) {
      const head = root.createDiv('fs-head');
      const title = head.createEl('button', { cls: 'fs-row fs-title' });
      setIcon(title.createSpan(), section.closed ? 'chevron-right' : 'chevron-down');
      title.createSpan({ text: section.name });
      title.onclick = async () => {
        section.closed = !section.closed;
        await this.plugin.saveAndRefresh();
      };
      // Up and down arrows. The top section can't go up, the bottom can't go down.
      const index = this.plugin.data.sections.indexOf(section);
      const up = this.iconButton(head, 'arrow-up', `Move ${section.name} up`,
        () => this.plugin.moveSection(section, -1));
      up.disabled = index === 0;
      const down = this.iconButton(head, 'arrow-down', `Move ${section.name} down`,
        () => this.plugin.moveSection(section, 1));
      down.disabled = index === this.plugin.data.sections.length - 1;
      this.iconButton(head, 'pencil', `Edit ${section.name}`,
        () => new SectionModal(this.plugin, section).open());

      const folders = section.folders
        .map(p => this.app.vault.getAbstractFileByPath(p))
        .filter(f => f instanceof TFolder)
        .sort(byName);
      folders.forEach(f => used.add(f.path));
      if (section.closed) continue;
      if (!folders.length) root.createDiv({ text: 'No folders yet. Tap the pencil to add some.', cls: 'fs-empty' });
      folders.forEach(f => this.item(root, f, 0, section));
    }

    // Everything not in a section goes at the bottom
    const rest = this.app.vault.getRoot().children
      .filter(f => !used.has(f.path) && !this.plugin.isSectioned(f.path))
      .sort(byName);
    if (this.plugin.data.sections.length && rest.length) root.createEl('hr');
    rest.forEach(f => this.item(root, f, 0, null));
    root.scrollTop = scroll;
  }

  iconButton(parent, icon, label, action) {
    const b = parent.createEl('button', { cls: 'fs-icon', attr: { 'aria-label': label } });
    setIcon(b, icon);
    b.onclick = action;
    return b;
  }

  item(parent, file, depth, section) {
    const isDir = file instanceof TFolder;
    const line = parent.createDiv('fs-head');
    const row = line.createEl('button', { cls: 'fs-row' });
    row.style.paddingLeft = `${8 + depth * 16}px`;
    const icon = isDir ? (this.expanded.has(file.path) ? 'folder-open' : 'folder') : 'file';
    setIcon(row.createSpan(), icon);
    const label = isDir || file.extension === 'md' ? (isDir ? file.name : file.basename) : file.name;
    row.createSpan({ text: label });

    row.onclick = () => {
      if (file instanceof TFile) { this.app.workspace.getLeaf(false).openFile(file); return; }
      this.expanded.has(file.path) ? this.expanded.delete(file.path) : this.expanded.add(file.path);
      this.render();
    };

    if (section && depth === 0) {
      this.iconButton(line, 'x', `Remove ${file.name} from ${section.name}`, async () => {
        section.folders = section.folders.filter(p => p !== file.path);
        await this.plugin.saveAndRefresh();
      });
    }
    if (isDir && this.expanded.has(file.path)) {
      [...file.children].sort(byName).forEach(c => this.item(parent, c, depth + 1, section));
    }
  }
}

module.exports = class FolderSections extends Plugin {
  async onload() {
    this.data = Object.assign({ sections: [] }, await this.loadData());
    this.registerView(VIEW, leaf => new SectionsView(leaf, this));
    this.addRibbonIcon('folder-tree', 'Open Folder Sections', () => this.activate());
    this.addCommand({ id: 'open', name: 'Open panel', callback: () => this.activate() });
    this.addCommand({ id: 'new-section', name: 'New section', callback: () => new SectionModal(this, null).open() });

    this.app.workspace.onLayoutReady(() => {
      this.registerEvent(this.app.vault.on('create', () => this.refresh()));
      this.registerEvent(this.app.vault.on('delete', async file => {
        for (const s of this.data.sections) s.folders = s.folders.filter(p => p !== file.path);
        await this.saveAndRefresh();
      }));
      this.registerEvent(this.app.vault.on('rename', async (file, oldPath) => {
        // Keep a renamed folder in its section. A folder moved inside another leaves it.
        for (const s of this.data.sections) {
          s.folders = s.folders.map(p => p === oldPath ? file.path : p).filter(p => !p.includes('/'));
        }
        await this.saveAndRefresh();
      }));
      this.refresh();
    });
  }
  mainFolders() {
    return this.app.vault.getRoot().children.filter(f => f instanceof TFolder).sort(byName);
  }
  isSectioned(path) {
    return this.data.sections.some(s => s.folders.includes(path));
  }
  refresh() {
    this.app.workspace.getLeavesOfType(VIEW).forEach(l => {
      if (l.view instanceof SectionsView) l.view.render();
    });
  }
  async moveSection(section, step) {
    const list = this.data.sections;
    const from = list.indexOf(section);
    const to = from + step; // -1 is up, 1 is down
    if (from < 0 || to < 0 || to >= list.length) return;
    [list[from], list[to]] = [list[to], list[from]]; // swap the two
    await this.saveAndRefresh();
  }
  async saveAndRefresh() {
    await this.saveData(this.data);
    this.refresh();
  }
  async activate() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW)[0];
    if (!leaf) {
      leaf = workspace.getLeftLeaf(false);
      await leaf.setViewState({ type: VIEW, active: true });
    }
    workspace.revealLeaf(leaf);
  }
};
