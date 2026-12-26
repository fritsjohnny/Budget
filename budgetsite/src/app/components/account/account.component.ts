import { ChangeDetectorRef, Component, OnInit, OnDestroy, Optional } from '@angular/core';
import { AssistantContext } from 'src/app/assistant/assistant-context';
import { MatDialog } from '@angular/material/dialog';
import { Accounts } from 'src/app/models/accounts.model';
import { AccountService } from 'src/app/services/account/account.service';
import { AccountYieldRangeService } from 'src/app/services/accountyieldrange/accountyieldrange.service';
import { CdkDragDrop, moveItemInArray } from '@angular/cdk/drag-drop';
import { AccountDialog } from './account-dialog';
import { AccountModernDialog } from './account-modern-dialog';
import { NotificationReader } from 'capacitor-notification-reader/src';
import { Messenger } from 'src/app/common/messenger';
import { delay, retryWhen, take, tap } from 'rxjs';

@Component({
  selector: 'app-account',
  templateUrl: './account.component.html',
  styleUrls: ['./account.component.scss'],
})
export class AccountComponent implements OnInit, OnDestroy {
  private removeContext?: () => void;
  accounts?: Accounts[];
  accountsVisible?: Accounts[];
  accountId?: number;
  reference?: string;
  referenceHead?: string;
  account: Accounts | undefined;
  hideProgress: boolean = false;
  loadingMessage: string = 'Carregando contas...';
  buttonName: string = '';

  get useModernLayout(): boolean {
    return localStorage.getItem('budgetLayout') === 'modern';
  }

  get modernLayoutContext(): AccountComponent {
    return this;
  }

  private get accountDialogPanelClass(): string | undefined {
    return this.useModernLayout ? 'modern-account-entry-dialog-panel' : undefined;
  }

  private get accountDialogComponent(): any {
    return this.useModernLayout ? AccountModernDialog : AccountDialog;
  }

  constructor(
    private accountService: AccountService,
    private accountYieldRangeService: AccountYieldRangeService,
    private cd: ChangeDetectorRef,
    public dialog: MatDialog,
    private messenger: Messenger,
    @Optional() private assistantContext?: AssistantContext
  ) {
    this.accountId = Number(localStorage.getItem('accountId'));
  }

  ngOnInit(): void {
    this.removeContext = this.assistantContext?.register('accounts', () => ({
      component: 'Account', selection: { accountId: this.accountId, reference: this.reference }
    }));
    this.refresh();
  }

  ngOnDestroy(): void { this.removeContext?.(); }

  ngAfterViewInit(): void {
    this.cd.detectChanges();
  }

  refreshRequest = 0;
  silentRefreshRequest = 0;
  isSilentRefreshing = false;
  private silentAccountListLoaded = false;
  private silentPostingsLoaded = false;

  private finishSilentRefreshPart(part: 'accountList' | 'postings'): void {
    if (part === 'accountList') this.silentAccountListLoaded = true;
    if (part === 'postings') this.silentPostingsLoaded = true;

    if (this.silentAccountListLoaded && this.silentPostingsLoaded) {
      this.isSilentRefreshing = false;
    }
  }

  onSilentPostingsRefreshCompleted(): void {
    this.finishSilentRefreshPart('postings');
  }

  refresh(showLoading: boolean = true, notifyPostings = true) {
    if (!this.reference) {
      return;
    }

    if (showLoading) {
      this.refreshRequest++;
      this.hideProgress = false;
    } else if (notifyPostings) {
      this.isSilentRefreshing = true;
      this.silentAccountListLoaded = false;
      this.silentPostingsLoaded = false;
      this.silentRefreshRequest++;
    } else {
      this.isSilentRefreshing = true;
      this.silentAccountListLoaded = false;
      this.silentPostingsLoaded = false;
    }

    // Lista completa continua sendo usada no dialog de manutenção
    this.accountService.read().subscribe({
      next: (accounts) => {
        this.accounts = accounts ?? [];
      },
      error: () => {
        this.accounts = [];
      },
    });

    // Lista visível no topo: ativas + desativadas com movimento na referência
    this.accountService.readAvailable(this.reference).pipe(
      retryWhen(errors =>
        errors.pipe(
          tap((err) => console.warn('🔁 Erro ao carregar contas disponíveis. Tentando novamente em 10 segundos...', err)),
          delay(10000)
        )
      )
    ).subscribe({
      next: (accounts) => {
        this.accountsVisible = (accounts ?? []).sort(
          (a, b) => (a.position ?? 9999) - (b.position ?? 9999)
        );

        const selectedAccount =
          this.accountsVisible.find((account) => account.id === this.accountId) ??
          this.accountsVisible[0];

        if (selectedAccount) {
          this.setAccount(selectedAccount);
        }

        if (showLoading) this.hideProgress = true;
        else this.finishSilentRefreshPart('accountList');
      },
      error: (err) => {
        console.error('Erro irrecuperável:', err);
        this.accountsVisible = [];
        if (showLoading) this.hideProgress = true;
        else this.finishSilentRefreshPart('accountList');
      },
    });
  }

  setReference(reference: string) {
    const changed = this.reference !== reference;

    this.reference = reference;

    this.referenceHead =
      this.reference.substr(4, 2) + '/' + this.reference.substr(0, 4);

    if (changed) {
      this.refresh();
    }
  }

  setAccount(account: Accounts) {
    if (account) {
      this.hideProgress = false;

      this.accountId = account.id;
      this.account = account;

      localStorage.setItem('accountId', account.id!.toString());
    }

    this.hideProgress = true;
  }

  getDescription(account: Accounts): string {
    if (!account || !account.name) {
      return '';
    }

    // pega todos os "(...)" e monta a 2ª linha
    const parensMatches = account.name.match(/\([^)]*\)/g) || [];
    account.hasParens = parensMatches.length > 0;

    const secondLine = parensMatches.join(' ').trim();

    // remove todos os "(...)" do texto principal (1ª linha)
    const firstLine = account.name
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    // monta o texto final com quebra de linha somente se existir conteúdo nos parênteses
    return secondLine ? `${firstLine}\n${secondLine}` : firstLine;
  }

  // getAccountsNotDisabled(accounts: Accounts[]) {

  //   return accounts?.filter(account => account.disabled == null || account.disabled == false);
  // }

  drop(event: CdkDragDrop<any[]>) {
    // moveItemInArray(this.accountsAvailable!, event.previousIndex, event.currentIndex);

    // if (event.previousContainer === event.container) {
    moveItemInArray(
      event.container.data,
      event.previousIndex,
      event.currentIndex
    );
    // } else {
    //   transferArrayItem(
    //     event.previousContainer.data,
    //     event.container.data,
    //     event.previousIndex,
    //     event.currentIndex,
    //   );
    // }
  }

  updateAccountFromChild(accountPatch: Partial<Accounts>): void {
    if (!accountPatch?.id) {
      return;
    }

    const applyPatch = (account: Accounts): Accounts =>
      account.id === accountPatch.id
        ? { ...account, ...accountPatch }
        : account;

    this.accounts = this.accounts?.map(applyPatch);
    this.accountsVisible = this.accountsVisible?.map(applyPatch);

    if (this.account?.id === accountPatch.id) {
      this.account = { ...this.account, ...accountPatch };
    }
  }

  accountDialog() {
    const dialogRef = this.dialog.open(this.accountDialogComponent, {
      width: '100%',
      maxWidth: '100%',
      panelClass: this.accountDialogPanelClass,
      data: this.accounts,
    });

    dialogRef.afterClosed().subscribe((result) => {
      if (result) {
        this.hideProgress = false;

        if (result.deleting) {
          this.accountService.delete(result.id).subscribe({
            next: () => {
              this.accounts = this.accounts!.filter((t) => t.id! != result.id!);

              if (this.accounts.length > 0) {
                this.setAccount(this.accounts[0]);
              }
            },
            error: () => (this.hideProgress = true),
          });
        } else if (result.editing) {
          this.accountService.update(result).subscribe({
            next: () => {
              const updateAccount = (account: Accounts): Accounts =>
                account.id === result.id
                  ? { ...account, ...result }
                  : account;

              this.accounts = (this.accounts ?? []).map(updateAccount);
              this.accountsVisible = (this.accountsVisible ?? []).map(updateAccount);

              const updatedAccount =
                this.accounts.find((account) => account.id === result.id) ?? result;

              if (result.disabled && this.accountsVisible.length > 0) {
                this.setAccount(this.accountsVisible[0]);
              } else {
                this.setAccount(updatedAccount);
              }

              this.accountYieldRangeService.replaceByAccount(result.id!, result.yieldRanges ?? []).subscribe({
                next: () => this.ngOnInit(),
                error: () => (this.hideProgress = true),
              });
            },
            error: () => (this.hideProgress = true),
          });
        } else {
          this.accountService.create(result).subscribe({
            next: (account) => {
              this.accountYieldRangeService.replaceByAccount(account.id!, result.yieldRanges ?? []).subscribe({
                next: () => {
                  this.setAccount(account);
                  this.ngOnInit();
                },
                error: () => (this.hideProgress = true),
              });
            },
            error: () => (this.hideProgress = true),
          });
        }
      }
    });
  }

  async openBankApp(): Promise<void> {
    if (!this.account?.appPackageName) {
      console.warn('Nenhum app de banco definido para esta conta.');
      return;
    }

    try {
      await NotificationReader.openApp({
        package: this.account.appPackageName,
      });
    } catch (err) {
      this.messenger.errorHandler(err);
      console.error('Erro ao abrir o app do banco:', err);
    }
  }
}
