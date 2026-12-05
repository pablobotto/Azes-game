import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SocketService } from '../../services/socket.service';
import { GameResult } from '../../services/game.service';
import { GameResultModalComponent } from './result-modal';

describe('GameResultModalComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [GameResultModalComponent],
      // sin el SocketService real: abriria una conexion al servidor
      providers: [provideZonelessChangeDetection(), { provide: SocketService, useValue: {} }],
    });
  });

  function render(result: GameResult, playerName: string, opponentName: string) {
    const fixture = TestBed.createComponent(GameResultModalComponent);
    fixture.componentRef.setInput('result', result);
    fixture.componentRef.setInput('playerName', playerName);
    fixture.componentRef.setInput('opponentName', opponentName);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { title: el.querySelector('h2')!.textContent!, classes: el.querySelector('.modal')!.classList };
  }

  it('muestra la victoria', () => {
    const { title, classes } = render('win', 'Ana', 'Beto');
    expect(title).toContain('Felicidades Ana');
    expect(classes).toContain('modal-win');
  });

  it('muestra la derrota con el nombre del rival', () => {
    const { title, classes } = render('lose', 'Ana', 'Beto');
    expect(title).toContain('Beto te acaba de ganar');
    expect(classes).toContain('modal-lose');
  });

  it('con nombres iguales, quien pierde no ve que gano', () => {
    const { title, classes } = render('lose', 'Ana', 'Ana');
    expect(title).not.toContain('Felicidades');
    expect(classes).toContain('modal-lose');
    expect(classes).not.toContain('modal-win');
  });

  it('muestra el empate aunque alguien se llame "empate"', () => {
    expect(render('tie', 'Ana', 'Beto').title).toContain('Empate');
    expect(render('win', 'empate', 'Beto').title).toContain('Felicidades');
  });
});
