import { Component, EventEmitter, Input, Output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { SocketService } from '../../services/socket.service';
import { GameResult } from '../../services/game.service';

@Component({
  selector: 'app-game-result-modal',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './result-modal.html',
  styleUrls: ['./result-modal.scss']
})
export class GameResultModalComponent {
  @Input() result: GameResult | null = null;
  @Input() playerName: string = '';
  @Input() opponentName: string = '';
  @Output() close = new EventEmitter<void>();
  rematchStarted = false;

  constructor(private socketService: SocketService) {
  }

  closeModal() {
    this.rematchStarted = false;
    this.close.emit();
  }
  startRematch() {
    this.rematchStarted = true;
    this.socketService.sendRematch();
  }
}