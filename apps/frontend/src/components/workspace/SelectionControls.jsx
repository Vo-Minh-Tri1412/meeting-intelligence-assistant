import { FiCheckSquare, FiSquare, FiTrash2, FiX } from "react-icons/fi";

/** Toolbar part of multi-select delete ("Chọn" → "Chọn tất cả" / "Xóa đã chọn (N)" / cancel). */
export function SelectionToolbar({
  selecting, selectedCount, selectableCount, deleting,
  onStart, onCancel, onToggleAll, onDelete, emptyHint = "Không có mục nào bạn có thể xóa",
}) {
  if (!selecting) {
    return (
      <button className="view-toggle media-select-start" onClick={onStart} disabled={!selectableCount}
        title={selectableCount ? "Chọn để xóa" : emptyHint}>
        <FiCheckSquare /> Chọn
      </button>
    );
  }
  return (
    <>
      <button className="view-toggle media-select-all" onClick={onToggleAll} disabled={!selectableCount}>
        {selectedCount && selectedCount === selectableCount ? "Bỏ chọn tất cả" : "Chọn tất cả"}
      </button>
      <button className="media-delete-selected" onClick={onDelete} disabled={!selectedCount || deleting}>
        <FiTrash2 /> {deleting ? "Đang xóa…" : `Xóa đã chọn (${selectedCount})`}
      </button>
      <button className="view-toggle" onClick={onCancel} aria-label="Hủy chọn"><FiX /></button>
    </>
  );
}

/** Checkbox shown on a card while selecting. */
export function SelectBox({ checked, disabled, onToggle, disabledHint = "Chỉ chủ sở hữu/host mới xóa được" }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} className="media-select-box"
      disabled={disabled} title={disabled ? disabledHint : "Chọn để xóa"} onClick={onToggle}>
      {checked ? <FiCheckSquare /> : <FiSquare />}
    </button>
  );
}
