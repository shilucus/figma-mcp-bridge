import { getFileKey } from "../figma/fileKey";
import { findNodeByIdAsync } from "../figma/lookup";
import type { OperationInput } from "../registry";

export const getMetadata = () => ({
  editorType: figma.editorType,
  fileName: figma.root.name,
  fileKey: getFileKey(),
  currentPageId: figma.currentPage.id,
  currentPageName: figma.currentPage.name,
  pageCount: figma.root.children.length,
  pages: figma.root.children.map((page) => ({
    id: page.id,
    name: page.name,
  })),
});

export const createPage = async ({ params }: OperationInput<"create_page">) => {
  const page = figma.createPage();

  if (params.name !== undefined) {
    page.name = params.name;
  }

  // The document is loaded with `documentAccess: "dynamic-page"`, so the
  // page must be switched with the async setter — assigning
  // `figma.currentPage` directly throws there.
  if (params.setAsCurrent === true) {
    await figma.setCurrentPageAsync(page);
  }

  return {
    pageId: page.id,
    pageName: page.name,
    index: figma.root.children.indexOf(page),
    isCurrentPage: figma.currentPage.id === page.id,
  };
};

/** Switches the editor's active page by ID or exact name (`dynamic-page` safe). */
export const navigateToPage = async ({ params }: OperationInput<"navigate_to_page">) => {
  let target: PageNode | undefined;

  if (params.pageId !== undefined) {
    const found = await findNodeByIdAsync(params.pageId);
    if (!found) {
      throw new Error(`Page not found: ${params.pageId}`);
    }
    if (found.type !== "PAGE") {
      throw new Error(`Node ${params.pageId} is a ${found.type}, not a PAGE`);
    }
    target = found;
  } else if (params.pageName !== undefined) {
    target = figma.root.children.find((page) => page.name === params.pageName);
    if (!target) {
      throw new Error(`Page not found with name: ${params.pageName}`);
    }
  } else {
    throw new Error("Either pageId or pageName is required for navigate_to_page");
  }

  await figma.setCurrentPageAsync(target);
  return {
    id: target.id,
    name: target.name,
  };
};
