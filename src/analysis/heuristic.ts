// Finding categories that give tempo, structure or style reasons: plausible for a small slip, but
// not checked on the board the way a tactic is.
export const HEURISTIC_CATEGORIES: string[] = [
  'premature_attack', 'pointless_check', 'inefficient_moves', 'development', 'early_queen', 'central_tension', 'premature_capture',
  'poor_trade', 'pawn_structure', 'passive_piece', 'piece_to_rim', 'king_pawns', 'missed_king_attack', 'failure_to_simplify', 'hunting_material',
];
